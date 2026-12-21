// @vitest-environment jsdom
import { test, expect, vi } from "vite-plus/test";
import {
  newerActivity,
  createActivityIndex,
  updateActivity,
  recentLifetime,
  pruneActivity,
  activityStatus,
} from "@renderer/features/app/utils/liveActivity";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";
const ref = { threadId: "t", turnId: "1", itemId: "a" };
const event = (
  event: DesktopConversationEvent["event"],
  requestId = "r",
  workspacePath = "/p",
) => ({ event, requestId, workspacePath });
const start = event({ ...ref, type: "turn" });
const question = event({
  ...ref,
  type: "planQuestionRequested",
  questionKey: "key",
  questions: [],
});
const end = event({ ...ref, type: "completed" });
test("deduplicates routes, respects simultaneous prompts, ignores superseded completions and expires results", () => {
  let rows = updateActivity([], start, 0);
  rows = updateActivity(rows, question, 1);
  rows = updateActivity(
    rows,
    event({ ...ref, type: "fileApprovalRequested", approvalKey: "a", changes: [], reason: null }),
    2,
  );
  rows = updateActivity(rows, event({ ...ref, type: "planQuestionClosed", questionKey: "key" }), 3);
  expect(activityStatus(rows[0])).toBe("approval");
  rows = updateActivity(rows, { ...start, workspacePath: "/other" }, 4);
  expect(rows).toHaveLength(2);
  rows = updateActivity(rows, { ...start, requestId: "next" }, 5);
  expect(updateActivity(rows, end, 6)).toBe(rows);
  rows = updateActivity(rows, { ...end, requestId: "next" }, 7);
  expect(pruneActivity(rows, recentLifetime + 7).map((row) => row.path)).toEqual(["/other"]);
});
test("routes only bound side chats and isolates child completions from the parent snapshot", () => {
  const index = createActivityIndex();
  index.observe(start);
  expect(index.observe({ ...start, sideChat: true })).toBeUndefined();
  index.observe({
    ...event({ ...ref, type: "turn", threadId: "side" }),
    sideChat: true,
    sideParent: "t",
  });
  index.observe(
    event({ ...ref, type: "childThreadsCreated", childThreadIds: ["child", "child", "t"] }),
  );
  index.observe(event({ ...ref, type: "subAgentCompleted", childThreadId: "child" }));
  index.observe(question);
  const { rows } = index.snapshot();
  expect(rows).toHaveLength(3);
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ thread: "t", status: "question" }),
      expect.objectContaining({ thread: "side", sideParent: "t", status: "running" }),
      expect.objectContaining({ thread: "child", childOf: "t", status: "completed" }),
    ]),
  );
  expect(JSON.stringify(rows)).not.toContain("questionKey");
});
test("late initialization cannot resurrect a dismissed activity and unconfirmed children can reconcile", () => {
  const index = createActivityIndex();
  const receive = vi.fn();
  const accept = newerActivity(receive);
  const first = index.observe(start)!;
  index.observe(event({ ...ref, type: "childThreadsCreated", childThreadIds: ["child"] }));
  const snapshot = index.observe(end)!;
  expect(snapshot.rows.find((r) => r.thread === "child")?.status).toBe("unknown");
  const confirmed = index.observe(
    event({ ...ref, type: "subAgentCompleted", childThreadId: "child" }),
  )!;
  expect(confirmed.rows.find((r) => r.thread === "child")?.status).toBe("completed");
  accept({ revision: confirmed.revision + 1, rows: [] });
  accept(first);
  accept(confirmed);
  expect(receive).toHaveBeenCalledTimes(1);
});
