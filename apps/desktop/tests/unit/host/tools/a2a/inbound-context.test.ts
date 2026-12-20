import { afterEach, expect, test, vi } from "vite-plus/test";
import { inboundTasks, type InboundExecutor } from "@host/orchestration/delegation/inboundTasks.ts";
import { runInboundTextTurn } from "@host/codex/turns/inboundTextTurn.ts";
import { inboundDelegations } from "@host/workspace/resources/inboundDelegations.ts";

vi.mock("@host/codex/turns/inboundTextTurn.ts", () => ({ runInboundTextTurn: vi.fn() }));

const owners: AbortController[] = [];
function lifetime() {
  const owner = new AbortController();
  owners.push(owner);
  return owner.signal;
}
afterEach(() => {
  for (const owner of owners.splice(0)) owner.abort();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function session(multiTurn?: boolean, execute?: InboundExecutor, changed?: () => void) {
  const signal = lifetime();
  const run = vi.fn<InboundExecutor>(
    execute ?? (async () => ({ state: "completed", text: "answer" })),
  );
  const tasks = inboundTasks(run, signal, multiTurn, changed);
  async function turn(messageId: string, text: string, contextId?: string, peerId?: string) {
    const task = tasks.submit(messageId, text, contextId, peerId);
    return tasks.wait(task.id, signal);
  }
  const input = () => run.mock.calls.at(-1)?.[0].text;
  return { tasks, turn, input, run, signal };
}

test("context is opt-in and isolated by listener, peer and context", async () => {
  const off = session();
  const first = await off.turn("first", "first request");
  await off.turn("second", "second request", first.contextId);
  expect(off.input()).toBe("second request");

  const on = session(true);
  const seed = await on.turn("seed", "peer A request", undefined, "peer-a");
  const context = seed.contextId;
  await on.turn("peer-b", "peer B request", context, "peer-b");
  expect(on.input()).toBe("peer B request");
  await on.turn("other-context", "different context", "other", "peer-a");
  expect(on.input()).toBe("different context");
  await on.turn("continue", "peer A follow-up", context, "peer-a");
  expect(on.input()).toContain("peer A request");
  expect(on.input()).toContain("answer");
  expect(on.input()).not.toContain("peer B request");
  expect(on.input()).not.toContain("different context");
  const otherListener = session(true);
  await otherListener.turn("fresh", "fresh request", context, "peer-a");
  expect(otherListener.input()).toBe("fresh request");
});

test("history is bounded by recent exchanges and leaves the full new request intact", async () => {
  const s = session(true);
  for (let i = 0; i < 6; i++) await s.turn(`m${i}`, `old request ${i}`, "context");
  await s.turn("follow", "short follow-up", "context");
  expect(s.input()).not.toContain("old request 0");
  expect(s.input()).not.toContain("old request 1");
  for (let i = 2; i < 6; i++) expect(s.input()).toContain(`old request ${i}`);
  const large = "x".repeat(16384);
  await s.turn("large", large, "context");
  expect(s.input()).toBe(large);
  const sized = session(true, async () => ({ state: "completed", text: "\\".repeat(4000) }));
  await sized.turn("large-a", "first", "context");
  await sized.turn("large-b", "second", "context");
  const current = "x".repeat(8000);
  await sized.turn("large-c", current, "context");
  expect(sized.input()).toContain("second");
  expect(sized.input()).not.toContain("first");
  expect(sized.input()?.endsWith(current)).toBe(true);
  expect(sized.input()?.length).toBeLessThanOrEqual(16384);
});

test("only completed exchanges enter history, even if an aborted executor reports success", async () => {
  vi.useFakeTimers();
  const late = Promise.withResolvers<Awaited<ReturnType<InboundExecutor>>>();
  const canceled = Promise.withResolvers<Awaited<ReturnType<InboundExecutor>>>();
  const s = session(true);
  await s.turn("ok", "keep me", "context");
  s.run.mockResolvedValueOnce({ state: "rejected" });
  await s.turn("rejected", "denied request", "context");
  s.run.mockResolvedValueOnce({ state: "failed" });
  await s.turn("failed", "failed request", "context");
  s.run.mockImplementationOnce(() => canceled.promise);
  const aborting = s.tasks.submit("canceled", "canceled request", "context");
  expect(s.tasks.cancel(aborting.id).state).toBe("working");
  canceled.resolve({ state: "completed", text: "canceled answer" });
  expect((await s.tasks.wait(aborting.id, s.signal)).state).toBe("canceled");
  s.run.mockImplementationOnce(() => late.promise);
  const timedOut = s.tasks.submit("late", "late request", "context");
  await vi.advanceTimersByTimeAsync(90000);
  expect(s.tasks.get(timedOut.id).state).toBe("failed");
  expect(() => s.tasks.submit("busy", "busy", "context")).toThrow("Agent busy");
  late.resolve({ state: "completed", text: "late answer" });
  await late.promise;
  await s.turn("follow", "follow-up", "context");
  expect(s.input()).toContain("keep me");
  expect(s.input()).not.toMatch(
    /denied request|failed request|canceled request|canceled answer|late request|late answer/,
  );
});

test("peer scoping applies to replay, get and cancel, not internal wait or local admin cancel", async () => {
  const gate = Promise.withResolvers<Awaited<ReturnType<InboundExecutor>>>();
  const s = session(true, () => gate.promise);
  const task = s.tasks.submit("one", "secret", "context", "peer-a");
  expect(task).not.toHaveProperty("peerId");
  expect(s.tasks.get(task.id, "peer-a")).toEqual(task);
  expect(() => s.tasks.get(task.id)).toThrow("Task not found");
  expect(() => s.tasks.get(task.id, "peer-b")).toThrow("Task not found");
  expect(() => s.tasks.cancel(task.id, "peer-b")).toThrow("Task not found");
  expect(s.tasks.submit("one", "secret", "context", "peer-a")).toEqual(task);
  expect(s.tasks.activity()).toMatchObject([{ id: task.id, peerId: "peer-a" }]);
  const waiting = s.tasks.wait(task.id, s.signal);
  s.tasks.cancel(task.id);
  gate.resolve({ state: "canceled" });
  expect(await waiting).toMatchObject({ state: "canceled" });
  s.run.mockResolvedValueOnce({ state: "completed", text: "independent answer" });
  const other = await s.turn("one", "secret", "context", "peer-b");
  expect(other.id).not.toBe(task.id);
  expect(other.answer).toBe("independent answer");
  expect(s.run).toHaveBeenCalledTimes(2);
});

test("revocation removes peer tasks and history, wakes waiters, and retains replay tombstones", async () => {
  const gate = Promise.withResolvers<Awaited<ReturnType<InboundExecutor>>>();
  const journal: string[] = [];
  const s = session(true, undefined, () => journal.push(s.tasks.activity()[0].state));
  const seed = await s.turn("one", "secret", "context", "peer-a");
  const kept = await s.turn("kept", "keep", "context", "peer-b");
  s.run.mockImplementationOnce(() => gate.promise);
  const task = s.tasks.submit("two", "active", "context", "peer-a");
  const waiting = s.tasks.wait(task.id, s.signal);
  s.tasks.revoke("peer-a");
  expect(journal.at(-1)).toBe("canceled");
  expect(await waiting).toMatchObject({ state: "canceled" });
  expect(s.run.mock.calls.at(-1)?.[0].signal.aborted).toBe(true);
  expect(() => s.tasks.get(seed.id, "peer-a")).toThrow("Task not found");
  expect(() => s.tasks.get(task.id, "peer-a")).toThrow("Task not found");
  expect(() => s.tasks.submit("one", "secret", "context", "peer-a")).toThrow("Message ID conflict");
  expect(s.tasks.activity()).toMatchObject([{ id: kept.id, peerId: "peer-b" }]);
  expect(() => s.tasks.submit("busy", "busy", "context", "peer-b")).toThrow("Agent busy");
  gate.resolve({ state: "completed", text: "revoked answer" });
  await gate.promise;
  await s.turn("one", "still peer B", "context", "peer-b");
  expect(s.input()).not.toMatch(/secret|active|revoked answer/);
});

test("changed observes the inserted task and terminal status without publishing prompt or answer", async () => {
  const states: string[] = [];
  const s = session(true, undefined, () => {
    const [row] = s.tasks.activity();
    expect(row).not.toHaveProperty("text");
    expect(row).not.toHaveProperty("answer");
    states.push(row.state);
  });
  await s.turn("one", "new request");
  expect(states).toEqual(["working", "completed"]);
});

test("each turn's exact input is approved under its peer before fresh isolated execution", async () => {
  const approve = vi.fn(
    async (_text: string, _signal: AbortSignal, _peerId?: string) => "once" as const,
  );
  const runner = vi.mocked(runInboundTextTurn).mockResolvedValue({ text: "first answer" });
  const { execute } = inboundDelegations(() => true, approve, "engine");
  const s = session(true, execute);
  await s.turn("first", "first request", "context", "peer-a");
  await s.turn("second", "follow-up", "context", "peer-a");
  const [approved, signal, peer] = approve.mock.calls[1];
  expect(approved).toContain("first request");
  expect(approved).toContain("first answer");
  expect(approved.endsWith("follow-up")).toBe(true);
  expect(peer).toBe("peer-a");
  expect(runner).toHaveBeenNthCalledWith(2, approved, signal, "engine");
  expect(approve.mock.invocationCallOrder[1]).toBeLessThan(runner.mock.invocationCallOrder[1]);
});

test("a completed exchange too large to retain blocks stale history", async () => {
  const { turn, input } = session(true);
  await turn("one", "old instruction", "ctx");
  await turn("two", "x".repeat(16384), "ctx");
  await turn("three", "continue", "ctx");
  expect(input()).toBe("continue");
});
