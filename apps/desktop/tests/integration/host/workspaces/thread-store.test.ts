import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "codexbun-threads-"));
  afterEachCleanup.push(root);
  const index = join(root, "bindings");
  const project = join(root, "项目 A");
  const other = join(root, "项目 B");
  for (const path of [index, project, other]) mkdirSync(path);
  const fresh = () => createThreadStore(index);
  const path = realpathSync.native(project);
  const legacy = join(index, createHash("sha256").update(path).digest("hex") + ".json");
  return { project: path, other, index, legacy, fresh };
}
const afterEachCleanup: string[] = [];
afterEach(() => {
  for (const root of afterEachCleanup.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("migrates the selected legacy binding and keeps it after starting a new thread", () => {
  const { project, index, legacy, fresh } = fixture();
  writeFileSync(join(index, "last-workspace.json"), JSON.stringify({ path: project }));
  writeFileSync(legacy, JSON.stringify({ path: project, threadId: "original" }));
  const store = fresh();
  expect(store.lastWorkspace()).toBe(project);
  expect(store.thread(project)).toBe("original");
  const threads = [{ id: "original", title: "会话 1" }];
  expect(store.list(project)).toEqual({ activeThreadId: "original", threads });
  expect(JSON.parse(readFileSync(legacy, "utf8"))).toEqual({ path: project, threadId: "original" });
  store.activate(project, null);
  expect(JSON.parse(readFileSync(legacy, "utf8"))).toEqual({
    path: project,
    revision: expect.any(String),
    activeThreadId: null,
    threads,
  });
  expect(fresh().thread(project)).toBeUndefined();
  expect(fresh().list(project)).toEqual({ activeThreadId: null, threads });
  fresh().activate(project, "original");
  expect(fresh().thread(project)).toBe("original");
  fresh().activate(project, null);
  fresh().bind(project, "second");
  expect(fresh().list(project)).toEqual({
    activeThreadId: "second",
    threads: [...threads, { id: "second", title: "会话 2" }],
  });
});

test("a mismatched legacy file is rejected, not adopted or overwritten", () => {
  const { project, other, legacy, fresh } = fixture();
  const wrong = JSON.stringify({ path: other, threadId: "foreign" });
  writeFileSync(legacy, wrong);
  expect(() => fresh().bind(project, "new")).toThrow();
  expect(() => fresh().list(project)).toThrow();
  expect(readFileSync(legacy, "utf8")).toBe(wrong);
});

test("persists new, switch and project-isolated selections without storing prompt bodies", () => {
  const { index, project, other, fresh } = fixture();
  const store = fresh();
  expect(store.list(project)).toEqual({ activeThreadId: null, threads: [] });
  store.select(project);
  store.bind(project, "a", "First topic\nprivate body sentinel");
  expect(() => store.bind(project, "replacement")).toThrow();
  store.activate(project, null);
  expect(() => store.bind(project, "a", "renamed")).toThrow();
  expect(fresh().list(project)).toEqual({
    activeThreadId: null,
    threads: [{ id: "a", title: "First topic" }],
  });
  store.bind(project, "b", "x".repeat(47) + " private suffix sentinel");
  store.select(other);
  store.bind(other, "c");
  for (const id of ["c", "missing"]) expect(() => store.activate(project, id)).toThrow();
  expect(fresh().thread(project)).toBe("b");
  store.activate(project, "a");
  const restarted = fresh();
  expect(restarted.lastWorkspace()).toBe(realpathSync.native(other));
  expect(restarted.list(other)).toEqual({
    activeThreadId: "c",
    threads: [{ id: "c", title: "会话 1" }],
  });
  expect(restarted.list(project)).toEqual({
    activeThreadId: "a",
    threads: [
      { id: "a", title: "First topic" },
      { id: "b", title: "x".repeat(47) },
    ],
  });
  for (const file of readdirSync(index))
    expect(readFileSync(join(index, file), "utf8")).not.toMatch(/private (body|suffix) sentinel/);
});

test.each(["bound", "renamed", "archived"] as const)(
  "validates persisted %s titles by Unicode code points without rewriting them",
  (field) => {
    const { project, legacy, fresh } = fixture();
    const store = fresh();
    store.select(project);
    const id = "title-fixture";
    function writeTitle(value: unknown) {
      const override = field === "renamed" ? { id, title: value } : { id, archivedTitle: value };
      const json = JSON.stringify({
        path: project,
        activeThreadId: null,
        threads: [{ id, title: field === "bound" ? value : "Original 标题" }],
        ...(field !== "bound" && { overrides: [override] }),
      });
      writeFileSync(legacy, json);
      return json;
    }
    for (const title of [
      "项目 Build 🧪",
      "A\tB",
      "字".repeat(48),
      "Build🧪" + "字".repeat(42),
      "🧪".repeat(48),
      "👩‍💻".repeat(16),
      "\uD800" + "🧪".repeat(47),
      "\uDC00\uD800" + "字".repeat(46),
    ]) {
      const json = writeTitle(title);
      const catalog = store.projectThreads(project);
      const actual =
        field === "bound"
          ? catalog.threads[0]?.title
          : field === "renamed"
            ? catalog.overrides?.[0]?.title
            : catalog.overrides?.[0]?.archivedTitle;
      expect(actual).toBe(title);
      expect(readFileSync(legacy, "utf8")).toBe(json);
    }
    const error =
      field === "bound"
        ? /Invalid saved workspace thread entry/
        : /Invalid saved workspace thread override/;
    for (const invalid of [
      "",
      " \t",
      "\u00A0leading",
      "trailing\uFEFF",
      null,
      "字".repeat(49),
      "🧪".repeat(49),
      "\uD800" + "🧪".repeat(48),
      "A\rB",
      "A\nB",
      "A\u2028B",
      "A\u2029B",
      "Trailing\n",
    ]) {
      const json = writeTitle(invalid);
      expect(() => store.projectThreads(project)).toThrow(error);
      expect(readFileSync(legacy, "utf8")).toBe(json);
    }
  },
);

test("local title and archive changes preserve binding identity and never write project history", () => {
  const { project, other, legacy, fresh } = fixture();
  const history = join(project, "history.jsonl");
  writeFileSync(history, '{"sentinel":"original history"}\n');
  const store = fresh();
  store.select(project);
  store.bind(project, "prior", "原始标题");
  store.activate(project, null);
  store.bind(project, "current");
  store.select(other);
  store.bind(other, "prior", "其他项目");
  const original = readFileSync(legacy);
  for (const title of ["  ", "标题\n私有内容", "字".repeat(49)])
    expect(() => store.editProjectThread(project, "prior", { kind: "rename", title })).toThrow(
      /会话名称/u,
    );
  expect(() => store.editProjectThread(project, "current", { kind: "archive" })).toThrow(/先切换/u);
  expect(() => store.editProjectThread(project, "invented", { kind: "archive" })).toThrow();
  expect(readFileSync(legacy)).toEqual(original);

  store.editProjectThread(project, "prior", { kind: "rename", title: "  项目记录  " });
  mkdirSync(`${legacy}.lock`);
  try {
    expect(() => fresh().editProjectThread(project, "prior", { kind: "archive" })).toThrow(/busy/i);
  } finally {
    rmdirSync(`${legacy}.lock`);
  }
  store.editProjectThread(project, "prior", { kind: "archive" });
  const restarted = fresh();
  expect(restarted.projectThreads(project)).toEqual({
    activeThreadId: "current",
    threads: [
      { id: "prior", title: "原始标题" },
      { id: "current", title: "会话 2" },
    ],
    overrides: [{ id: "prior", title: "项目记录", archivedTitle: "项目记录" }],
  });
  expect(() => restarted.activate(project, "prior")).toThrow(/已归档/u);
  expect(() => restarted.commitRoute(project, "current", "prior", true)).toThrow(/已归档/u);
  expect(restarted.lastWorkspace()).toBe(realpathSync.native(other));
  expect(restarted.projectThreads(realpathSync.native(other)).overrides).toBeUndefined();
  restarted.editProjectThread(project, "prior", { kind: "restore" });
  expect(fresh().projectThreads(project).overrides).toEqual([{ id: "prior", title: "项目记录" }]);
  expect(fresh().thread(project)).toBe("current");
  fresh().activate(project, "prior");
  expect(fresh().thread(project)).toBe("prior");
  expect(readFileSync(history, "utf8")).toBe('{"sentinel":"original history"}\n');
});

test("metadata edits preserve a discovered registry route without promoting it to a binding", () => {
  const { project, index, legacy, fresh } = fixture();
  const store = fresh();
  store.select(project);
  store.bind(project, "prior");
  store.commitRoute(project, "prior", "discovered", true);
  const registry = join(index, "last-workspace.json");
  const original = readFileSync(registry);
  store.editProjectThread(
    project,
    "discovered",
    { kind: "rename", title: "本地名称" },
    {
      id: "discovered",
      title: "Codex 名称",
    },
  );
  store.editProjectThread(project, "prior", { kind: "archive" });
  expect(readFileSync(registry)).toEqual(original);
  expect(JSON.parse(readFileSync(legacy, "utf8")).activeThreadId).toBe("prior");
  expect(fresh().thread(project)).toBe("discovered");
  expect(
    fresh()
      .projectThreads(project)
      .threads.map(({ id }) => id),
  ).toEqual(["prior"]);
  store.activate(project, null);
  expect(fresh().thread(project)).toBeUndefined();
  expect(fresh().projectThreads(project).overrides).toHaveLength(2);
});

test("an abandoned lock fails closed for writers, without blocking reads or another project", () => {
  const { project, other, legacy, fresh } = fixture();
  fresh().bind(project, "old");
  const committed = readFileSync(legacy);
  const lock = `${legacy}.lock`;
  mkdirSync(lock);
  expect(() => fresh().activate(project, null)).toThrow(/stop all CodexBun hosts/);
  expect(() => fresh().bind(project, "not-written")).toThrow(/busy/);
  expect(fresh().thread(project)).toBe("old");
  expect(readFileSync(legacy)).toEqual(committed);
  fresh().bind(other, "independent");
  rmdirSync(lock);
  fresh().activate(project, null);
  expect(fresh().list(project).activeThreadId).toBeNull();
});
async function raceStores(index: string, targets: string[], action: string) {
  const source = new URL(
    "../../../../src/host/workspace/threads/store/threadStore.ts",
    import.meta.url,
  ).href;
  const script = `
    import { createThreadStore } from ${JSON.stringify(source)};
    const [index, target] = process.argv.slice(1);
    const store = createThreadStore(index);
    process.stdin.once('data', () => {
      try { ${action} }
      catch (error) {
        if (!/Workspace already has an active thread|catalog is busy|已尝试继续此回合/.test(error.message)) throw error;
        process.exitCode = 2;
      }
    });
    console.log('ready');`;
  const racers = targets.map((target) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, index, target], {
      stdio: "pipe",
    });
    const done = once(child, "close").then(([code]) => code);
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const ready = Promise.race([
      once(child.stdout, "data"),
      done.then(() => {
        throw new Error(stderr || "Racer exited before ready");
      }),
    ]);
    return { child, ready, done };
  });
  try {
    await Promise.all(racers.map((racer) => racer.ready));
    for (const { child } of racers) child.stdin.end("go");
    return await Promise.all(racers.map((racer) => racer.done));
  } finally {
    for (const { child } of racers) if (child.exitCode === null) child.kill();
    await Promise.all(racers.map((racer) => racer.done));
  }
}

test("two independent host processes racing for a new selection commit exactly one binding", async () => {
  const { project, index, fresh } = fixture();
  fresh().bind(project, "first");
  fresh().activate(project, null);
  const targets = ["left", "right"];
  const codes = await raceStores(index, targets, `store.bind(${JSON.stringify(project)}, target)`);
  expect(codes).toEqual(expect.arrayContaining([0, 2]));
  const winner = targets[codes.indexOf(0)]!;
  const catalog = fresh().list(project);
  expect(catalog.activeThreadId).toBe(winner);
  expect(catalog.threads.map(({ id }) => id)).toEqual(["first", winner]);
});

test("concurrent picker registrations are committed or explicitly busy, never lost", async () => {
  const { project, other, index, fresh } = fixture();
  const targets = [project, other];
  const codes = await raceStores(index, targets, "store.select(target)");
  expect(codes).toContain(0);
  for (const [i, code] of codes.entries()) {
    expect([0, 2]).toContain(code);
    if (code === 2) fresh().select(targets[i]!);
  }
  expect(fresh().savedPaths().sort()).toEqual(targets.sort());
});

test("a registered canonical directory cannot be redirected to an unpicked directory", () => {
  const { project, other, fresh } = fixture();
  const store = fresh();
  store.select(project);
  rmdirSync(project);
  symlinkSync(other, project, process.platform === "win32" ? "junction" : "dir");
  expect(store.projectCatalog()).toEqual({ registeredCount: 1, paths: [] });
  expect(store.savedPaths()).toEqual([]);
  expect(store.lastWorkspace()).toBeNull();
  expect(() => store.projectThreads(project)).toThrow(/inaccessible/i);
  expect(() => store.commitRoute(project, null, null)).toThrow(/inaccessible/i);
  expect(() => store.projectThreads(other)).toThrow(/unknown/i);
});

test("a malformed registry is reported, not treated as a new workspace or overwritten", () => {
  const { index, project, fresh } = fixture();
  const file = join(index, "last-workspace.json");
  const store = fresh();
  expect(store.projectCatalog()).toEqual({ registeredCount: 0, paths: [] });
  for (const invalid of ["{", "[]", "{}", '{"path":123}', '{"path":"relative"}']) {
    writeFileSync(file, invalid);
    expect(store.lastWorkspace()).toBeNull();
    expect(() => store.projectCatalog()).toThrow(/invalid saved project registry/i);
    expect(() => store.select(project)).toThrow(/invalid saved project registry/i);
    expect(readFileSync(file, "utf8")).toBe(invalid);
  }
});

test("only picker selections and a valid legacy hint survive restart as saved projects", () => {
  const { index, project, other, fresh } = fixture();
  const file = join(index, "last-workspace.json");
  const store = fresh();
  store.bind(other, "orphan");
  writeFileSync(file, JSON.stringify({ path: join(index, "missing") }));
  expect(store.savedPaths()).toEqual([]);
  writeFileSync(file, JSON.stringify({ path: project }));
  expect(store.savedPaths()).toEqual([project]);
  expect(() => store.projectThreads(other)).toThrow(/unknown/i);
  expect(() => store.commitRoute(other, "orphan", "orphan")).toThrow(/unknown/i);
  expect(() => store.select(file)).toThrow(/directory/i);
  const before = readFileSync(file);
  mkdirSync(`${file}.lock`);
  expect(() => fresh().select(other)).toThrow(/busy/i);
  expect(readFileSync(file)).toEqual(before);
  rmdirSync(`${file}.lock`);
  store.select(other);
  fresh().select(project);
  expect(fresh().savedPaths()).toEqual([project, other]);
  expect(fresh().lastWorkspace()).toBe(project);
  expect(fresh().projectThreads(other).activeThreadId).toBe("orphan");
  rmdirSync(project);
  expect(fresh().savedPaths()).toEqual([other]);
  expect(fresh().lastWorkspace()).toBeNull();
  expect(() => store.projectThreads(project)).toThrow(/inaccessible/i);
});

test("publishes a cross-project route atomically and lets later catalog mutations supersede it", () => {
  const { project, other, legacy, fresh } = fixture();
  const store = fresh();
  store.select(project);
  store.bind(project, "a");
  store.activate(project, null);
  store.bind(project, "b");
  store.select(other);
  mkdirSync(`${legacy}.lock`);
  expect(() => store.commitRoute(project, "b", "a")).toThrow(/busy/i);
  expect(fresh().lastWorkspace()).toBe(other);
  expect(fresh().projectThreads(project).activeThreadId).toBe("b");
  rmdirSync(`${legacy}.lock`);
  expect(() => store.commitRoute(project, "a", "a")).toThrow(/changed/i);
  const catalog = readFileSync(legacy);
  store.commitRoute(project, "b", "a");
  expect(readFileSync(legacy)).toEqual(catalog);
  expect(fresh().lastWorkspace()).toBe(project);
  expect(fresh().projectThreads(project).activeThreadId).toBe("a");
  store.activate(project, null);
  fresh().bind(project, "c");
  expect(store.thread(project)).toBe("c");
});

test("reopens a bounded snapshot of locally bound sidebar rows on a fresh store", () => {
  const { project, index, legacy, fresh } = fixture();
  const store = fresh();
  store.select(project);
  for (let i = 0; i < 56; i++) {
    store.activate(project, null);
    store.bind(project, `local-${i}`);
  }
  store.activate(project, "local-0");
  store.editProjectThread(project, "local-0", { kind: "rename", title: "Local title" });
  store.editProjectThread(project, "local-55", { kind: "archive" });
  store.editProjectThread(
    project,
    "discovered",
    { kind: "archive" },
    {
      id: "discovered",
      title: "Private engine fallback",
    },
  );
  // Even a historical archive fallback on a bound ID is not a title source.
  const local = JSON.parse(readFileSync(legacy, "utf8"));
  local.overrides.find((row: { id: string }) => row.id === "local-55").archivedTitle =
    "Private bound fallback";
  writeFileSync(legacy, JSON.stringify(local));
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
  store.saveSidebarSnapshot(project);
  const file = join(index, "last-sidebar-threads.json");
  const saved = readFileSync(file, "utf8");
  expect(saved).not.toMatch(/Private|discovered|Local title/u);
  expect(readdirSync(index).some((file) => file.endsWith(".tmp"))).toBe(false);
  const restarted = fresh();
  const result = restarted.readSidebarSnapshot(project)!;
  expect(result.activeThreadId).toBe("local-0");
  expect(result.threads).toHaveLength(49);
  expect(result.threads[0]).toEqual({ id: "local-0", title: "Local title" });
  expect(result.threads.map((row) => row.id)).not.toContain("local-6");
  expect(result.archivedThreads).toEqual([{ id: "local-55", title: "会话 56" }]);

  const envelope = JSON.parse(saved);
  // A discovered route and a forged/title-bearing snapshot cannot expose account rows.
  store.commitRoute(project, "local-0", "engine-active", true);
  writeFileSync(
    file,
    JSON.stringify({
      ...envelope,
      ids: ["engine-active", "discovered", "local-0"],
      title: "Private",
    }),
  );
  expect(fresh().readSidebarSnapshot(project)).toEqual({
    activeThreadId: null,
    threads: [{ id: "local-0", title: "Local title" }],
  });
  expect(fresh().thread(project)).toBe("engine-active");
  writeFileSync(
    file,
    JSON.stringify({ ...envelope, ids: Array.from({ length: 51 }, (_, i) => `row-${i}`) }),
  );
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
  writeFileSync(file, "x".repeat(49 * 1024));
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
  writeFileSync(file, "{");
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
});

test("a stale, empty or failed close cannot replace the last successful sidebar snapshot", () => {
  const { project, other, index, legacy, fresh } = fixture();
  const store = fresh();
  store.select(project);
  store.bind(project, "bound");
  store.saveSidebarSnapshot(project);
  const file = join(index, "last-sidebar-threads.json");
  const saved = readFileSync(file, "utf8");
  const otherPath = store.select(other);
  store.saveSidebarSnapshot(project);
  store.saveSidebarSnapshot(otherPath);
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
  expect(fresh().readSidebarSnapshot(otherPath)).toBeNull();
  store.bind(otherPath, "bound");
  expect(fresh().readSidebarSnapshot(otherPath)).toBeNull(); // The project hash also must match.
  store.select(project);

  mkdirSync(`${legacy}.lock`);
  expect(() => store.saveSidebarSnapshot(project)).toThrow(/busy/u);
  expect(readFileSync(file, "utf8")).toBe(saved);
  rmdirSync(`${legacy}.lock`);
  const catalog = readFileSync(legacy, "utf8");
  writeFileSync(legacy, "{");
  expect(() => store.saveSidebarSnapshot(project)).toThrow();
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
  expect(readFileSync(file, "utf8")).toBe(saved);
  writeFileSync(legacy, catalog);
  expect(fresh().readSidebarSnapshot(project)?.threads).toEqual([{ id: "bound", title: "会话 1" }]);
});

test("a continuation claim survives restart and cannot be reused with another window or request", () => {
  const { index, fresh } = fixture();
  fresh().claimContinuation("t:a", "b");
  expect(() => fresh().claimContinuation("t:a", "b")).toThrow(/已尝试/);
  expect(() => fresh().claimContinuation("t", "a:b")).not.toThrow();
  expect(() => fresh().claimContinuation("t:a", "c")).not.toThrow();
  const markers = readdirSync(index);
  expect(markers).toHaveLength(3);
  for (const name of markers) {
    expect(name).toMatch(/^continued-[a-f0-9]{64}$/u);
    expect(readFileSync(join(index, name)).length).toBe(0);
  }
});

test("racing hosts cannot both claim the same interrupted source turn", async () => {
  const { index } = fixture();
  const codes = await raceStores(
    index,
    ["same", "same"],
    'store.claimContinuation("thread", target)',
  );
  expect(codes).toEqual(expect.arrayContaining([0, 2]));
});

test("permanent deletion reserves the catalog, preserves a failed deletion and keeps the selected chat", async () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-delete-"));
  try {
    const store = createThreadStore(join(root, "catalog"));
    const project = store.select(root);
    store.registerMobileThread(project, "prior", "Prior");
    store.bind(project, "current", "Current");
    const remove = vi.fn();
    await expect(store.deleteThread(project, "current", remove)).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
    await expect(
      store.deleteThread(project, "prior", async () => {
        expect(() => store.activate(project, "prior")).toThrow(/busy/i);
        throw new Error("engine refused");
      }),
    ).rejects.toThrow("engine refused");
    expect(store.list(project).threads.map((row) => row.id)).toContain("prior");
    await store.deleteThread(project, "prior", async () => {});
    expect(store.list(project)).toMatchObject({
      activeThreadId: "current",
      threads: [{ id: "current" }],
    });
    await expect(
      store.deleteThread(
        project,
        "current",
        async () => {
          throw new Error("refused");
        },
        true,
      ),
    ).rejects.toThrow("refused");
    expect(store.thread(project)).toBe("current");
    await store.deleteThread(project, "current", async () => {}, true);
    expect(store.list(project)).toMatchObject({ activeThreadId: null, threads: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("clearing a previewed startup cache preserves newer snapshots and durable thread data", () => {
  const { project, fresh } = fixture();
  const store = fresh();
  expect(store.sidebarCachePreview()).toBeNull();
  store.select(project);
  store.bind(project, "first");
  store.saveSidebarSnapshot(project);
  const initial = store.sidebarCachePreview()!;
  expect(initial.bytes).toBeGreaterThan(0);
  store.activate(project, null);
  store.bind(project, "second");
  store.saveSidebarSnapshot(project);
  expect(store.clearSidebarCache(initial.version)).toBe(false);
  const replacement = store.sidebarCachePreview()!;
  expect(store.clearSidebarCache(replacement.version)).toBe(true);
  expect(store.clearSidebarCache(replacement.version)).toBe(false);
  expect(fresh().readSidebarSnapshot(project)).toBeNull();
  expect(fresh().thread(project)).toBe("second");
  store.saveSidebarSnapshot(project);
  expect(store.readSidebarSnapshot(project)?.activeThreadId).toBe("second");
});
