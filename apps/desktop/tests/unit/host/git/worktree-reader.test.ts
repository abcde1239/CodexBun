import { expect, test, vi } from "vite-plus/test";
import { createWorktreeReader } from "@host/tools/git/worktreeReader.ts";
import type { WorktreeReply, WorktreeRequest } from "@host/tools/git/worktreeProtocol.ts";

const local = vi.hoisted(() => ({ readGitStatus: vi.fn(), readGitDiff: vi.fn() }));
vi.mock("@host/tools/git/worktree.ts", () => local);

function fakeWorker() {
  const worker = Object.assign(new EventTarget(), {
    postMessage: vi.fn<(request: WorktreeRequest) => void>(),
    terminate: vi.fn(),
    reply(this: EventTarget, data: WorktreeReply) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    },
  });
  return worker;
}
const status = { isRepository: true, branch: "main", entries: [], truncated: false };

test("worktree reads stay lazy, correlate concurrent replies and release the idle worker", async () => {
  vi.useFakeTimers();
  try {
    const worker = fakeWorker();
    const start = vi.fn(() => worker as unknown as Worker);
    const reader = createWorktreeReader(start);
    expect(start).not.toHaveBeenCalled();
    const a = reader.status("A"),
      b = reader.status("B");
    expect(start).toHaveBeenCalledTimes(1);
    worker.reply({ id: 2, kind: "status", status });
    await expect(b).resolves.toEqual(status);
    vi.advanceTimersByTime(6000);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.reply({ id: 1, kind: "status", status: { ...status, branch: "a" } });
    await expect(a).resolves.toMatchObject({ branch: "a" });
    vi.advanceTimersByTime(5000);
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("switching projects drains cancelled reads without offering a late unstage candidate", async () => {
  const worker = fakeWorker();
  const reader = createWorktreeReader(() => worker as unknown as Worker);
  const offer = vi.fn();
  const patch = reader.diff("A", { path: "a", group: "staged" }, false, offer, {
    signal: new AbortController().signal,
    listedModification: false,
  });
  const list = reader.status("A");
  reader.cancel();
  expect(
    worker.postMessage.mock.calls
      .slice(2)
      .map(([r]) => r)
      .sort((a, b) => a.id - b.id),
  ).toEqual([
    { id: 1, kind: "cancel" },
    { id: 2, kind: "cancel" },
  ]);
  worker.reply({
    id: 1,
    kind: "diff",
    diff: { text: "late", truncated: false },
    candidate: { path: "a", baseBlob: "a", stagedBlob: "b", mode: "100644" },
  });
  worker.reply({ id: 2, kind: "status", status });
  await expect(patch).rejects.toThrow();
  await expect(list).rejects.toThrow();
  expect(offer).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

test("worker exit fails outstanding reads without replay and a new request can recover", async () => {
  const a = fakeWorker(),
    b = fakeWorker();
  const start = vi.fn().mockReturnValueOnce(a).mockReturnValueOnce(b);
  const reader = createWorktreeReader(start);
  const pending = reader.status("A");
  a.dispatchEvent(new Event("close"));
  await expect(pending).rejects.toThrow();
  expect(start).toHaveBeenCalledOnce();
  const retry = reader.status("A");
  a.reply({ id: 2, kind: "status", status: { ...status, branch: "old" } });
  b.reply({ id: 2, kind: "status", status });
  await expect(retry).resolves.toEqual(status);
  reader.cancel();
});

test("a stopped Git process preserves the termination receipt across the worker boundary", async () => {
  const worker = fakeWorker();
  const reader = createWorktreeReader(() => worker as unknown as Worker);
  const pending = reader.status("A");
  worker.reply({ id: 1, kind: "stopped", reason: "timed-out", termination: "unconfirmed" });
  await expect(pending).rejects.toMatchObject({ reason: "timed-out", termination: "unconfirmed" });
  reader.cancel();
});

test("comparison queries keep window generations distinct and discard replies from a cancelled project", async () => {
  const worker = fakeWorker();
  const reader = createWorktreeReader(() => worker as unknown as Worker);
  const tip = { ref: "HEAD", oid: "a".repeat(40) };
  const owner = {};
  const refs = reader.compare("A", owner, { kind: "refs" });
  const history = reader.compare("A", owner, { kind: "history", tip });
  reader.invalidateComparisons();
  const endpoint = { tip, commitOid: tip.oid };
  const selection = { base: endpoint, head: endpoint, ignoreWhitespaceChanges: true };
  const stats = reader.compare("A", owner, { kind: "stats", selection });
  const patch = reader.compare("A", {}, { kind: "patch", selection, path: "file" });
  const requests = worker.postMessage.mock.calls.map(([request]) => request);
  const generations = requests.map((request) =>
    request.kind === "comparison" ? request.generation : null,
  );
  expect(generations[0]).not.toBeNull();
  expect(generations[0]).toBe(generations[1]);
  expect(generations[2]).not.toBe(generations[1]);
  expect(generations[3]).not.toBe(generations[2]);
  expect(requests[3]).toMatchObject({
    cwd: "A",
    query: { kind: "patch", selection, path: "file" },
  });
  worker.reply({
    id: 4,
    kind: "comparison",
    result: { kind: "patch", value: { patch: "ok", truncated: false } },
  });
  worker.reply({
    id: 3,
    kind: "comparison",
    result: { kind: "stats", value: { files: [], truncated: false } },
  });
  await expect(patch).resolves.toMatchObject({ patch: "ok" });
  await expect(stats).resolves.toMatchObject({ files: [] });
  reader.cancel();
  worker.reply({
    id: 1,
    kind: "comparison",
    result: { kind: "refs", value: { head: tip, refs: [], truncated: false } },
  });
  worker.reply({
    id: 2,
    kind: "comparison",
    result: { kind: "history", value: { commits: [], truncated: false } },
  });
  await expect(refs).rejects.toThrow();
  await expect(history).rejects.toThrow();
});

test("a mismatched comparison result is rejected rather than cast to the requested type", async () => {
  const worker = fakeWorker();
  const reader = createWorktreeReader(() => worker as unknown as Worker);
  const pending = reader.compare("A", {}, { kind: "refs" });
  worker.reply({
    id: 1,
    kind: "comparison",
    result: { kind: "stats", value: { files: [], truncated: false } },
  });
  await expect(pending).rejects.toThrow();
  reader.cancel();
});

test("superseding one preview keeps the worker warm while closing the project retires it", async () => {
  const worker = fakeWorker();
  const start = vi.fn(() => worker as unknown as Worker);
  const reader = createWorktreeReader(start);
  const controller = new AbortController();
  const pending = reader.diff("A", { path: "first", group: "unstaged" }, false, vi.fn(), {
    signal: controller.signal,
    listedModification: true,
  });
  controller.abort();
  worker.reply({ id: 1, kind: "stopped", reason: "cancelled", termination: "confirmed" });
  await expect(pending).rejects.toMatchObject({ reason: "cancelled" });
  expect(worker.terminate).not.toHaveBeenCalled();
  const next = reader.status("A");
  worker.reply({ id: 2, kind: "status", status });
  await expect(next).resolves.toEqual(status);
  expect(start).toHaveBeenCalledOnce();
  reader.cancel();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

test("local reads carry the project lifetime and reject late candidates after closure", async () => {
  const reader = createWorktreeReader();
  const gate = Promise.withResolvers<void>();
  const offer = vi.fn();
  local.readGitStatus.mockImplementationOnce(async () => {
    await gate.promise;
    return status;
  });
  local.readGitDiff.mockImplementationOnce(async (_cwd, _selection, _ignore, send) => {
    await gate.promise;
    send({});
    return {};
  });
  const list = reader.status("A");
  const patch = reader.diff("A", { path: "file", group: "staged" }, false, offer, {
    signal: new AbortController().signal,
    listedModification: false,
  });
  reader.cancel();
  gate.resolve();
  expect((await Promise.allSettled([list, patch])).map((entry) => entry.status)).toEqual([
    "rejected",
    "rejected",
  ]);
  expect(local.readGitStatus.mock.calls[0][1].aborted).toBe(true);
  expect(local.readGitDiff.mock.calls[0][4].signal.aborted).toBe(true);
  expect(offer).not.toHaveBeenCalled();
});
