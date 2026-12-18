import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import {
  allocateScratch,
  createProjectlessDirectoryStore,
  overlapsScratch,
  projectlessProtectedPaths,
} from "@host/workspace/localChat/localScratch";
import { createThreadStore } from "@host/workspace/threads/store/threadStore";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace";
import { measureDeviceStorage } from "@host/workspace/localChat/deviceStorage";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-directory-")));
  roots.push(root);
  const app = join(root, "app"),
    base = join(app, "local-chats"),
    first = join(root, "first"),
    second = join(root, "second");
  for (const dir of [app, first, second]) mkdirSync(dir);
  const store = createThreadStore(join(app, "threads"));
  const protectedPaths = () => projectlessProtectedPaths(store);
  let picked: string[] = [];
  const settings = createProjectlessDirectoryStore(base, protectedPaths, async () => picked);
  const choose = (path?: string) => {
    picked = path ? [path] : [];
    return settings.choose({
      mode: path ? "custom" : "default",
      revision: settings.read().revision,
    });
  };
  const chat = () => {
    const id = randomUUID();
    const scratch = allocateScratch(base, protectedPaths);
    try {
      scratch.bind(id, id);
      return { id, cwd: scratch.cwd() };
    } finally {
      scratch.dispose();
    }
  };
  return { root, app, base, first, second, store, settings, protectedPaths, choose, chat };
}

test("a fresh window resolves legacy and custom registrations after changing and resetting the default", async () => {
  const f = setup();
  const legacy = f.chat();
  await f.choose(f.first);
  const one = f.chat();
  await f.choose(f.second);
  const two = f.chat();
  await f.choose();
  const next = f.chat();
  expect([legacy, one, two, next].map((row) => dirname(row.cwd))).toEqual([
    f.base,
    f.first,
    f.second,
    f.base,
  ]);
  expect(readdirSync(f.first)).toEqual([basename(one.cwd)]);
  const host = createWindowWorkspace(
    async () => [f.first],
    { onEvent() {} },
    undefined,
    createThreadStore(join(f.app, "threads")),
    f.base,
  );
  try {
    for (const row of [legacy, one, two, next]) {
      const owner = await host.startLocalChat({ threadId: row.id });
      expect(await host.listWorkspaceThreads({ workspacePath: owner.path })).toMatchObject({
        activeThreadId: row.id,
      });
      expect(host.localChatTitle(row.id)).toBe(row.id);
      expect(existsSync(join(f.base, row.id + ".json"))).toBe(true);
      expect(allocateCwd(row.id)).toBe(row.cwd);
    }
    await expect(host.selectWorkspace()).rejects.toThrow(/私有目录/);
    writeFileSync(join(one.cwd, "output"), "contents");
    writeFileSync(join(f.first, "unrelated"), "x".repeat(6000));
    const [before, after] = await Promise.all([
      measureDeviceStorage(f.app, join(f.root, "codex")),
      measureDeviceStorage(f.app, join(f.root, "codex"), [f.first]),
    ]);
    const usage = (rows: typeof before) => rows.find((r) => r.category === "localChats")!;
    expect(usage(before).bytes - usage(after).bytes).toBe(8);
    expect(usage(before).partial).toBe(false);
    expect(usage(after).partial).toBe(true);
  } finally {
    await host.close();
  }
  function allocateCwd(id: string) {
    const scratch = allocateScratch(f.base, f.protectedPaths, id);
    try {
      return scratch.cwd();
    } finally {
      scratch.dispose();
    }
  }
});

test("rechecks physical identities and live registrations and keeps old rows independent of an unavailable default", async () => {
  const f = setup();
  const old = f.chat();
  await f.choose(f.first);
  const one = f.chat();
  await f.choose(f.second);
  const draft = allocateScratch(f.base, f.protectedPaths);
  try {
    await f.choose();
    expect(overlapsScratch(f.base, draft.cwd())).toBe(true);
    f.store.select(f.second);
    expect(() => draft.cwd()).toThrow();
  } finally {
    draft.dispose();
  }
  await f.choose(f.first);
  renameSync(f.first, f.first + "-old");
  mkdirSync(f.first);
  expect(() => allocateScratch(f.base, f.protectedPaths)).toThrow();
  expect(() => allocateScratch(f.base, f.protectedPaths, one.id)).toThrow();
  const legacy = allocateScratch(f.base, f.protectedPaths, old.id);
  try {
    expect(legacy.cwd()).toBe(old.cwd);
  } finally {
    legacy.dispose();
  }
  await f.choose();
  expect(dirname(f.chat().cwd)).toBe(f.base);
});

test("picker cancellation preserves the revision and invalid, stale or overlapping choices cannot commit", async () => {
  const f = setup();
  const before = f.settings.read();
  expect(await f.settings.choose({ mode: "custom", revision: before.revision })).toEqual(before);
  const selected = await f.choose(f.first);
  await expect(f.settings.choose({ mode: "default", revision: before.revision })).rejects.toThrow();
  await expect(
    f.settings.choose({ mode: "custom", revision: selected.revision, path: f.second } as never),
  ).rejects.toThrow();
  f.store.select(f.second);
  const link = join(f.root, "link");
  symlinkSync(f.first, link, process.platform === "win32" ? "junction" : "dir");
  const sub = join(f.second, "child");
  mkdirSync(sub);
  for (const path of [f.root, f.app, f.base, f.second, sub, link])
    await expect(f.choose(path)).rejects.toThrow();
  expect(f.settings.read()).toEqual(selected);
});
