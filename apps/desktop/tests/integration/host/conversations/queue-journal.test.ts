import {
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import { createQueueJournal } from "@host/workspace/turns/queueJournal.ts";
import { createMessageQueue } from "@host/workspace/turns/messageQueue.ts";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const runtime = vi.hoisted(() => ({ platform: undefined as NodeJS.Platform | undefined }));
vi.mock("node:process", async (original) => {
  const actual = await original<typeof import("node:process")>();
  return {
    ...actual,
    get platform() {
      return runtime.platform ?? actual.platform;
    },
  };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    fsyncSync: vi.fn(actual.fsyncSync),
    openSync: vi.fn(actual.openSync),
    renameSync: vi.fn(actual.renameSync),
    rmdirSync: vi.fn(actual.rmdirSync),
    rmSync: vi.fn(actual.rmSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKXcAAAAASUVORK5CYII=";
let sandbox: string;
let root: string;
let workspace: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "codexbun-queue-"));
  root = join(sandbox, "journal");
  workspace = join(sandbox, "workspace");
  mkdirSync(workspace);
  workspace = realpathSync.native(workspace);
});

afterEach(() => {
  runtime.platform = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(openAppServer).mockReset();
  for (const fn of [fsyncSync, openSync, renameSync, rmdirSync, rmSync, writeFileSync])
    vi.mocked(fn).mockReset();
  rmSync(sandbox, { recursive: true, force: true });
});

function row(id: string, threadId = "thread"): DurableQueueRow {
  return {
    id,
    origin: { workspacePath: workspace, threadId, turnId: "turn", requestId: `request-${id}` },
    text: id,
    images: [],
  };
}

function journalFiles() {
  return readdirSync(root).filter((name) => name.endsWith(".json"));
}

// Thread catalog coverage does not exercise queue payload recovery or the
// on-disk removal that must finish before the caller can send a recovered row.
test("reopens an image-only row without writing or consuming it, and persists take", () => {
  const journal = createQueueJournal(root);
  expect(journal.list(workspace, "thread")).toEqual([]);
  expect(existsSync(root)).toBe(false);
  const saved = { ...row("../queued"), text: "", images: [png], options: { effort: "high" } };
  journal.put({ ...saved, origin: { ...saved.origin, workspacePath: `${workspace}${sep}.` } });
  const files = journalFiles();
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^[a-f0-9]{64}\.json$/u);
  const file = join(root, files[0]!);
  const before = readFileSync(file);
  expect(before.toString()).not.toContain(png);
  expect(readdirSync(root).filter((name) => name.endsWith(".payload"))).toHaveLength(1);
  const reopened = createQueueJournal(root);
  const restored = reopened.list(workspace, "thread");
  expect(restored).toEqual([saved]);
  restored[0]!.images.pop();
  restored[0]!.origin.turnId = "changed";
  restored[0]!.options!.effort = "low";
  expect(reopened.list(workspace, "thread")).toEqual([saved]);
  expect(readFileSync(file)).toEqual(before);
  expect(reopened.take(workspace, "thread", saved.id)).toEqual(saved);
  expect(readdirSync(root).some((name) => name.endsWith(".payload"))).toBe(false);
  const again = createQueueJournal(root);
  expect(again.list(workspace, "thread")).toEqual([]);
  expect(() => again.take(workspace, "thread", saved.id)).toThrow("未找到");
});

test("recovers file-only queue payloads and rejects changed or path-bearing attachment replays", () => {
  const project = { path: workspace, name: "fixture" };
  const { origin } = row("file");
  const file = { name: "notes.txt", mimeType: "text/plain", base64: "aGVsbG8=" };
  const queued = {
    ...origin,
    queuedRequestId: "file",
    text: "",
    attachments: [file],
  };
  const first = createMessageQueue(root);
  first.enqueue(project, queued);
  first.clear();
  const reopened = createMessageQueue(root);
  expect(reopened.listRecovered(project, origin.threadId)).toMatchObject([
    { id: "file", text: "", images: [], attachments: [file] },
  ]);
  const restore = (attachments: NonNullable<DurableQueueRow["attachments"]>) =>
    reopened.reserveRecovered(project, origin.threadId, "file", "", [], undefined, attachments);
  expect(() => restore([])).toThrow();
  expect(() => restore([{ ...file, base64: "Y2hhbmdlZA==" }])).toThrow();

  const fileName = join(root, journalFiles()[0]!);
  const valid = readFileSync(fileName, "utf8");
  const corrupt = JSON.parse(valid);
  expect(valid).not.toContain(file.base64);
  expect(corrupt.rows[0].payloadId).toMatch(/^[a-f0-9]{64}$/);
  corrupt.rows[0].payloadId = "../escape";
  writeFileSync(fileName, JSON.stringify(corrupt));
  expect(() => reopened.listRecovered(project, origin.threadId)).toThrow();
  writeFileSync(fileName, valid);

  const restored = restore([file]);
  const dispatch = reopened.prepareDispatch(project, restored);
  dispatch.claim();
  dispatch.finishClaim(false);
  expect(restored.attachments).toEqual([file]);
  expect(reopened.listRecovered(project, origin.threadId)).toEqual([]);
});

test("persists order, edits, in-place puts and deletes across fresh instances", () => {
  const journal = createQueueJournal(root);
  for (const id of ["a", "b", "c"]) journal.put(row(id));
  const reopened = createQueueJournal(root);
  reopened.update(workspace, "thread", "a", { action: "up" });
  reopened.update(workspace, "thread", "a", { action: "down" });
  reopened.update(workspace, "thread", "c", { action: "up" });
  reopened.put({ ...row("c"), text: "替换" });
  expect(() => reopened.restore(row("c"))).toThrow("无法恢复队列消息：该标识已存在。");
  reopened.update(workspace, "thread", "a", { action: "edit", text: "已编辑" });
  expect(
    createQueueJournal(root)
      .list(workspace, "thread")
      .map(({ id, text }) => [id, text]),
  ).toEqual([
    ["b", "b"],
    ["c", "替换"],
    ["a", "已编辑"],
  ]);
  reopened.remove(workspace, "thread", "c");
  reopened.remove(workspace, "thread", "c");
  expect(
    createQueueJournal(root)
      .list(workspace, "thread")
      .map(({ id }) => id),
  ).toEqual(["b", "a"]);
});

test("enqueue rejects an existing journal ID without replacing the saved payload", () => {
  const journal = createQueueJournal(root);
  const saved = row("duplicate");
  journal.put(saved);
  const file = join(root, journalFiles()[0]!);
  const before = readFileSync(file);
  const rename = vi.mocked(renameSync).mockClear();
  const observe = vi.fn();
  const queue = createMessageQueue(root, observe);
  expect(() =>
    queue.enqueue(
      { name: "project", path: workspace },
      { ...saved.origin, queuedRequestId: saved.id, text: "different payload" },
    ),
  ).toThrow("排队消息标识已存在");
  expect(rename).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(before);
  expect(queue.peek()).toBeUndefined();
  expect(observe).not.toHaveBeenCalled();
});

test("enqueue reads an existing journal snapshot only once and under its lock", () => {
  const journal = createQueueJournal(root);
  const saved = row("existing");
  journal.put(saved);
  const file = join(root, journalFiles()[0]!);
  const open = vi.mocked(openSync);
  const fsOpen = open.getMockImplementation()!;
  const lockHeldAtRead: boolean[] = [];
  open.mockImplementation((path, flags, mode) => {
    if (path === file) lockHeldAtRead.push(existsSync(`${file}.lock`));
    return fsOpen(path, flags, mode);
  });

  const next = row("next");
  const queue = createMessageQueue(root);
  queue.enqueue(
    { name: "project", path: workspace },
    { ...next.origin, queuedRequestId: next.id, text: next.text },
  );
  expect(lockHeldAtRead).toEqual([true]);
  expect(journal.list(workspace, "thread")).toEqual([saved, next]);
  queue.clear();
});

function failedReplace(platform: NodeJS.Platform, code: string, wakeLate = false) {
  const journal = createQueueJournal(root);
  journal.put(row("saved"));
  const name = journalFiles()[0]!;
  const file = join(root, name);
  const saved = readFileSync(file);
  runtime.platform = platform;
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const waits: number[] = [];
  vi.spyOn(Atomics, "wait").mockImplementation((_array, _index, _value, delay = 0) => {
    waits.push(delay);
    now += wakeLate ? 10 : delay;
    return "timed-out";
  });
  const error = Object.assign(new Error(`rename failed: ${code}`), { code });
  const rename = vi.mocked(renameSync).mockClear();
  const fail = () => {
    expect(readFileSync(file)).toEqual(saved);
    throw error;
  };
  return { journal, name, file, saved, waits, error, rename, fail };
}

test.each(["EPERM", "EACCES", "EBUSY"])(
  "retries a transient Windows %s on the same flushed temp and commits once",
  (code) => {
    const { journal, name, file, waits, rename, fail } = failedReplace("win32", code);
    rename.mockImplementationOnce(fail);
    const write = vi.mocked(writeFileSync).mockClear();
    journal.put(row("new"));
    expect(rename).toHaveBeenCalledTimes(2);
    const [temp] = rename.mock.calls[0]!;
    expect(rename.mock.calls).toEqual([
      [temp, file],
      [temp, file],
    ]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([1]);
    expect(journal.list(workspace, "thread")).toEqual([row("saved"), row("new")]);
    expect(readdirSync(root)).toEqual([name]);
  },
);

test("bounds persistent Windows rename failures and preserves the original journal bytes", () => {
  const { journal, name, file, saved, waits, error, rename, fail } = failedReplace(
    "win32",
    "EPERM",
  );
  rename.mockImplementation(fail);
  expect(() => journal.put(row("new"))).toThrow(error);
  expect(rename).toHaveBeenCalledTimes(4);
  expect(waits).toEqual([1, 2, 4]);
  expect(waits.reduce((total, delay) => total + delay, 0)).toBeLessThanOrEqual(10);
  expect(readFileSync(file)).toEqual(saved);
  expect(readdirSync(root)).toEqual([name]);
});

test("preserves the rename error even when both temp and lock cleanup fail", () => {
  const { journal, file, saved, error, rename, fail } = failedReplace("win32", "EPERM");
  rename.mockImplementation(fail);
  const rm = vi
    .mocked(rmSync)
    .mockClear()
    .mockImplementationOnce(() => {
      throw new Error("temp cleanup failed");
    });
  const rmdir = vi
    .mocked(rmdirSync)
    .mockClear()
    .mockImplementationOnce(() => {
      throw new Error("lock cleanup failed");
    });
  let thrown: unknown;
  try {
    journal.put(row("new"));
  } catch (failure) {
    thrown = failure;
  }
  expect(thrown).toBe(error);
  expect(rm).toHaveBeenCalledExactlyOnceWith(rename.mock.calls[0]![0], { force: true });
  expect(rmdir).toHaveBeenCalledExactlyOnceWith(`${file}.lock`);
  expect(readFileSync(file)).toEqual(saved);
});

test.each([
  ["win32", "ENOENT"],
  ["linux", "EPERM"],
] as const)("does not retry %s %s", (platform, code) => {
  const { journal, name, waits, error, rename, fail } = failedReplace(platform, code);
  rename.mockImplementation(fail);
  expect(() => journal.put(row("new"))).toThrow(error);
  expect(rename).toHaveBeenCalledTimes(1);
  expect(waits).toEqual([]);
  expect(readdirSync(root)).toEqual([name]);
});

test("does not retry after waking at the Windows rename deadline", () => {
  const { journal, waits, error, rename, fail } = failedReplace("win32", "EPERM", true);
  rename.mockImplementation(fail);
  expect(() => journal.put(row("new"))).toThrow(error);
  expect(rename).toHaveBeenCalledTimes(1);
  expect(waits).toEqual([1]);
});

test.each([false, true])(
  "parks an unsent FIFO claim after lock release fails (rename retried: %s)",
  (retry) => {
    const project = { name: "project", path: workspace };
    const queue = createMessageQueue(root);
    const saved = { ...row("next"), text: "not sent", images: [png] };
    queue.enqueue(project, { ...saved.origin, ...saved, queuedRequestId: saved.id });
    const name = journalFiles()[0]!;
    const lock = join(root, `${name}.lock`);
    const journal = createQueueJournal(root);
    const staged = queue.shift()!;
    runtime.platform = "win32";
    const dispatch = queue.prepareDispatch(project, staged);
    const rename = vi.mocked(renameSync).mockClear();
    const removeLock = vi
      .mocked(rmdirSync)
      .mockClear()
      .mockImplementationOnce(() => {
        throw Object.assign(new Error(`do not log ${workspace}`), { code: "EPERM" });
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (retry) {
      vi.spyOn(performance, "now").mockReturnValue(0);
      vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
      rename.mockImplementationOnce(() => {
        throw Object.assign(new Error("busy"), { code: "EPERM" });
      });
    }
    expect(() => dispatch.claim()).toThrow("队列日志已替换。未能释放队列锁");
    expect(rename).toHaveBeenCalledTimes(retry ? 2 : 1);
    expect(journal.list(workspace, "thread")).toEqual([]);
    expect(dispatch.rollback(true)).toBe("backup");
    expect(queue.peek()).toBeUndefined();
    expect(removeLock).toHaveBeenCalledExactlyOnceWith(lock);
    expect(existsSync(lock)).toBe(true);
    expect(warn.mock.calls.flat().join(" ")).not.toContain(workspace);
    expect(queue.listRecovered(project, "thread")).toEqual([
      { ...saved, persistenceUnconfirmed: true },
    ]);
    expect(queue.listRecovered(project, "other-thread")).toEqual([]);
    const otherPath = join(sandbox, "other-project");
    mkdirSync(otherPath);
    expect(queue.listRecovered({ ...project, path: otherPath }, "thread")).toEqual([]);
    queue.clear(); // A route refresh does not destroy this window's parked payload.
    expect(createMessageQueue(root).listRecovered(project, "thread")).toEqual([]);

    // The host's existing abandonment event arrives before any starting event.
    const queued = {
      ...initialChatState(workspace),
      history: { status: "ready" as const, threadId: "thread" },
      queue: [
        {
          id: saved.id,
          prompt: saved.text,
          imageCount: 1,
          origin: saved.origin,
          acknowledged: true as const,
        },
      ],
    };
    const paused = chatReducer(queued, {
      type: "receive",
      message: {
        workspacePath: workspace,
        requestId: saved.id,
        event: {
          type: "queuedMessageAbandoned",
          origin: saved.origin,
          persistenceUnconfirmed: true,
        },
      },
    });
    expect(paused.queue[0]).toMatchObject({ abandoned: true, persistenceUnconfirmed: true });
    expect(paused.turns).toEqual([]);

    // Explicit recovery remains gated by the same journal; no reaping or resend.
    const reserve = () => queue.reserveRecovered(project, "thread", saved.id, saved.text, [png]);
    const blocked = queue.prepareDispatch(project, reserve());
    expect(() => blocked.claim()).toThrow("正在使用");
    expect(blocked.rollback(false)).toBe("backup");
    expect(removeLock).toHaveBeenCalledTimes(1);

    rmdirSync(lock); // The fixture releases the residual lock, not the journal.
    const restored = queue.prepareDispatch(project, reserve());
    restored.claim();
    restored.finishClaim(false);
    expect(queue.listRecovered(project, "thread")).toEqual([]);
  },
);

test("a parked backup cannot overwrite or take a different journal row with the same ID", () => {
  const project = { name: "project", path: workspace };
  const saved = row("same");
  const journal = createQueueJournal(root);
  journal.put(saved);
  const queue = createMessageQueue(root);
  const reserve = () => queue.reserveRecovered(project, "thread", saved.id, saved.text, []);
  const dispatch = queue.prepareDispatch(project, reserve());
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(rmdirSync).mockImplementationOnce(() => {
    throw new Error("lock release failed");
  });
  expect(() => dispatch.claim()).toThrow("未能释放队列锁");
  expect(dispatch.rollback(false)).toBe("backup");
  rmdirSync(join(root, `${journalFiles()[0]!}.lock`));
  const different = { ...saved, text: "changed by another writer" };
  journal.put(different);
  expect(dispatch.rollback(false)).toBe("backup");
  const resend = queue.prepareDispatch(project, reserve());
  expect(() => resend.claim()).toThrow("暂停消息已失效");
  expect(resend.rollback(false)).toBe("backup");
  expect(queue.removeRecovered(project, "thread", saved.id)).toEqual({ removed: true });
  expect(journal.list(workspace, "thread")).toEqual([different]);
});

function failDirectorySync() {
  runtime.platform = "linux";
  const open = vi.mocked(openSync);
  const fsOpen = open.getMockImplementation()!;
  const sync = vi.mocked(fsyncSync);
  const fsSync = sync.getMockImplementation()!;
  const file = join(root, journalFiles()[0]!);
  let directoryFd: number | undefined;
  open.mockImplementation((path, flags, mode) => {
    if (path === root && flags === "r") {
      // Windows Node cannot open a directory fd; supply a real stand-in fd so
      // the failure happens at fsync, not at open or while flushing the temp.
      directoryFd = fsOpen(file, "r");
      return directoryFd;
    }
    return fsOpen(path, flags, mode);
  });
  sync.mockImplementation((fd) => {
    if (fd === directoryFd) {
      directoryFd = undefined;
      throw new Error("directory fsync failed");
    }
    fsSync(fd);
  });
}

test("an enqueue rejected after directory fsync failure never enters the runnable FIFO", () => {
  const project = { name: "project", path: workspace };
  const journal = createQueueJournal(root);
  journal.put(row("previous"));
  const observe = vi.fn();
  const queue = createMessageQueue(root, observe);
  const next = row("next");
  failDirectorySync();
  expect(() =>
    queue.enqueue(project, { ...next.origin, ...next, queuedRequestId: next.id }),
  ).toThrow("无法确认目录已刷盘");
  expect(queue.peek()).toBeUndefined();
  expect(observe).not.toHaveBeenCalled();
  expect(journal.list(workspace, "thread")).toEqual([row("previous"), next]);
  expect(queue.listRecovered(project, "thread")).toEqual([
    row("previous"),
    { ...next, persistenceUnconfirmed: true },
  ]);
});

test("directory sync failure after take retains the claim for confirmed restoration", () => {
  const project = { name: "project", path: workspace };
  const journal = createQueueJournal(root);
  const saved = row("saved");
  journal.put(saved);
  const queue = createMessageQueue(root);
  const dispatch = queue.prepareDispatch(
    project,
    queue.reserveRecovered(project, "thread", saved.id, saved.text, []),
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
  failDirectorySync();
  expect(() => dispatch.claim()).toThrow("无法确认目录已刷盘");
  expect(journal.list(workspace, "thread")).toEqual([]);
  runtime.platform = "win32"; // No directory sync on the recovery attempt.
  expect(dispatch.rollback(false)).toBe("restored");
  expect(journal.list(workspace, "thread")).toEqual([saved]);
  expect(queue.listRecovered(project, "thread")).toEqual([saved]);
});

test("rollback confirms an already restored row even if its lock release fails", () => {
  const project = { name: "project", path: workspace };
  const journal = createQueueJournal(root);
  const saved = row("saved");
  journal.put(saved);
  const queue = createMessageQueue(root);
  const dispatch = queue.prepareDispatch(
    project,
    queue.reserveRecovered(project, "thread", saved.id, saved.text, []),
  );
  dispatch.claim();
  runtime.platform = "win32";
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(rmdirSync).mockImplementationOnce(() => {
    throw new Error("restore lock release failed");
  });
  expect(dispatch.rollback(false)).toBe("restored");
  expect(queue.listRecovered(project, "thread")).toEqual([saved]);
  expect(() => journal.remove(workspace, "thread", saved.id)).toThrow("正在使用");
});

test("a failed automatic claim parks the row across lane retirement but not across windows", async () => {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const threadId = "12345678-1234-1234-1234-123456789abc";
  const turnId = "first-turn";
  const route = { workspacePath: workspace, requestId: "first" };
  const events: DesktopConversationEvent[] = [];
  const starts = vi.fn();
  const started = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<Packet["result"]>();
  let server: Parameters<typeof openAppServer>[0] | undefined;
  const oldLaneClosed = vi.fn();
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    return {
      async request(method) {
        if (method === "thread/start") {
          server = options;
          return readOnlyReceipt(threadId, workspace);
        }
        if (method === "thread/read")
          return { thread: { id: threadId, cwd: workspace, ephemeral: false, turns: [] } };
        if (method === "thread/turns/list") return { data: [], nextCursor: null };
        if (method === "thread/list")
          return {
            data: [{ id: threadId, cwd: workspace, source: "cli", ephemeral: false }],
            nextCursor: null,
          };
        if (method === "turn/start") {
          starts();
          started.resolve();
          return ack.promise;
        }
        throw new Error(`Unexpected App Server request: ${method}`);
      },
      async close() {
        if (options === server) oldLaneClosed();
      },
    };
  });
  const otherPath = join(sandbox, "other-project");
  mkdirSync(otherPath);
  const store = createThreadStore(join(sandbox, "index"));
  store.registerMobileProject(otherPath);
  const scratch = join(sandbox, "scratch");
  const host = createConcurrentWindowWorkspace(
    async () => [workspace],
    { onEvent() {} },
    (event) => events.push(event),
    store,
    scratch,
  );
  try {
    await host.selectWorkspace();
    await host.getConversationHistory({ workspacePath: workspace });
    host.submitMessage({ ...route, expectedThreadId: null, text: "first" });
    await started.promise;
    ack.resolve({ turn: { id: turnId } });
    await vi.waitFor(() =>
      expect(events).toContainEqual({ ...route, event: { type: "turn", threadId, turnId } }),
    );
    const queued = { ...route, threadId, turnId, queuedRequestId: "next", text: "not sent" };
    host.queueMessage(queued);
    runtime.platform = "win32";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(rmdirSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("lock still held"), { code: "EPERM" });
    });
    server!.onNotification({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed", durationMs: 10 } },
    });
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          requestId: "next",
          event: expect.objectContaining({ type: "error" }),
        }),
      ),
    );
    const followUp = events
      .filter(({ requestId }) => requestId === "next")
      .map(({ event }) => event);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(followUp).not.toContainEqual(expect.objectContaining({ type: "queuedMessageStarting" }));
    expect(followUp).toContainEqual(
      expect.objectContaining({ type: "queuedMessageAbandoned", persistenceUnconfirmed: true }),
    );
    expect(followUp).toContainEqual(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("仅保留在当前窗口"),
      }),
    );
    const target = { workspacePath: workspace, threadId };
    expect(host.listRecoveredQueue(target)).toMatchObject([
      { id: "next", text: "not sent", persistenceUnconfirmed: true },
    ]);
    expect(createQueueJournal(join(sandbox, "queue-journal")).list(workspace, threadId)).toEqual(
      [],
    );
    await host.openSavedProject({ workspacePath: otherPath, threadId: null });
    await vi.waitFor(() => expect(oldLaneClosed).toHaveBeenCalledTimes(1));
    expect(() => host.listRecoveredQueue(target)).toThrow();
    await host.openSavedProject(target);
    expect(host.listRecoveredQueue(target)).toMatchObject([
      { id: "next", text: "not sent", persistenceUnconfirmed: true },
    ]);
    expect(starts).toHaveBeenCalledTimes(1);

    const anotherWindow = createConcurrentWindowWorkspace(
      async () => [workspace],
      { onEvent() {} },
      undefined,
      store,
      scratch,
    );
    try {
      await anotherWindow.openSavedProject(target);
      expect(anotherWindow.listRecoveredQueue(target)).toEqual([]);
    } finally {
      await anotherWindow.close();
    }
  } finally {
    await host.close();
  }
});

test("rejects corrupt or foreign snapshots without repairing or replacing them", () => {
  const journal = createQueueJournal(root);
  journal.put(row("same"));
  const [name] = journalFiles();
  const file = join(root, name!);
  const valid = readFileSync(file, "utf8");
  const otherWorkspace = join(sandbox, "other-workspace");
  mkdirSync(otherWorkspace);
  journal.put({ ...row("same"), origin: { ...row("same").origin, workspacePath: otherWorkspace } });
  const foreign = journalFiles().find((entry) => entry !== name)!;
  copyFileSync(join(root, foreign), file);
  expect(() => createQueueJournal(root).list(workspace, "thread")).toThrow("不属于当前会话");
  const original = row("same");
  const foreignRow = { ...original, origin: { ...original.origin, threadId: "other" } };
  for (const corrupt of [
    "{",
    JSON.stringify({
      version: 1,
      workspacePath: workspace,
      threadId: "thread",
      rows: [foreignRow],
    }),
    JSON.stringify({
      version: 1,
      workspacePath: workspace,
      threadId: "thread",
      rows: [original, original],
    }),
    valid.replace('"images":[]', '"images":["https://example.invalid/image.png"]'),
    valid.replace('"images":[]', '"images":[],"options":{"effort":null}'),
  ]) {
    writeFileSync(file, corrupt);
    const reopened = createQueueJournal(root);
    expect(() => reopened.list(workspace, "thread")).toThrow("队列日志损坏");
    expect(() => reopened.put(row("new"))).toThrow("队列日志损坏");
    expect(readFileSync(file, "utf8")).toBe(corrupt);
  }
  truncateSync(file, 8 * 1024 * 1024 + 1);
  expect(() => createQueueJournal(root).list(workspace, "thread")).toThrow("超出大小限制");
});

test("a held lock rejects mutations for its owner without blocking another thread", () => {
  const journal = createQueueJournal(root);
  journal.put(row("first"));
  const [name] = journalFiles();
  const lock = join(root, `${name}.lock`);
  mkdirSync(lock);
  const reopened = createQueueJournal(root);
  expect(() => reopened.take(workspace, "thread", "first")).toThrow("正在使用");
  expect(() => reopened.put(row("second"))).toThrow("正在使用");
  expect(reopened.list(workspace, "thread")).toEqual([row("first")]);
  expect(existsSync(lock)).toBe(true);
  reopened.put(row("second", "other-thread"));
  expect(reopened.list(workspace, "other-thread")).toEqual([row("second", "other-thread")]);
});

test("rejects invalid input and bounds the number of rows without changing saved data", () => {
  const journal = createQueueJournal(root);
  expect(() => journal.put({ ...row("a"), text: " \n" })).toThrow("须包含文字、图片或文件");
  expect(() => journal.put({ ...row("a"), options: { model: " " } })).toThrow("模型选项无效");
  expect(() => journal.put({ ...row("a"), images: ["data:image/png;base64,AAAA"] })).toThrow(
    "队列图片",
  );
  expect(() => journal.put({ ...row("a"), text: "字".repeat(32_769) })).toThrow("96 KiB");
  const rows = Array.from({ length: 32 }, (_, index) => row(`row-${index}`));
  for (const entry of rows) journal.put(entry);
  expect(() => journal.put(row("overflow"))).toThrow("最多保存 32 条");
  expect(() => journal.update(workspace, "thread", "row-0", { action: "edit", text: " " })).toThrow(
    "须包含文字、图片或文件",
  );
  expect(createQueueJournal(root).list(workspace, "thread")).toEqual(rows);
});

test("upgrades a legacy inline payload on mutation, keeping shared data until the last reference", () => {
  const journal = createQueueJournal(root);
  journal.put(row("old"));
  const file = join(root, journalFiles()[0]!);
  const old = { ...row("old"), images: [png] };
  writeFileSync(
    file,
    JSON.stringify({ version: 1, workspacePath: workspace, threadId: "thread", rows: [old] }),
  );
  expect(journal.list(workspace, "thread")).toEqual([old]);
  journal.put({ ...old, id: "new" });
  vi.mocked(openSync).mockClear();
  const recovered = journal.list(workspace, "thread");
  expect(
    vi
      .mocked(openSync)
      .mock.calls.filter(([name]) => typeof name === "string" && name.endsWith(".payload")),
  ).toHaveLength(1);
  recovered[0].images.pop();
  expect(recovered[1].images).toEqual([png]);
  expect(readFileSync(file, "utf8")).not.toContain(png);
  journal.take(workspace, "thread", "old");
  expect(journal.take(workspace, "thread", "new")?.images).toEqual([png]);
  expect(readdirSync(root).some((name) => name.endsWith(".payload"))).toBe(false);
});

test("keeps a 100 MiB staged reference across journal reopen without serializing the body", () => {
  const saved = {
    ...row("upload"),
    attachments: [
      {
        name: "data.bin",
        mimeType: "application/octet-stream",
        base64: "",
        upload: { id: "a".repeat(32), digest: "b".repeat(64), size: 100 * 1024 ** 2 },
      },
    ],
  };
  createQueueJournal(root).put(saved);
  expect(createQueueJournal(root).list(workspace, "thread")).toEqual([saved]);
});
