import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { responseFeed } from "@host/app/mobile/responseFeed.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopNotifications } from "@host/platform/notifications.ts";
import { defaultDesktopNotifications } from "@shared/app/notifications.ts";
let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});
test("notifies once per completed turn in foreground and background when enabled", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-notify-"));
  const deliver = vi.fn(),
    file = join(root, "notifications.json"),
    box = desktopNotifications(file, deliver);
  box.set({ ...defaultDesktopNotifications, enabled: true, sound: false });
  const added = vi.fn();
  const unsubscribe = box.subscribe(added);
  const message = {
    workspacePath: "project-a",
    requestId: "request",
    event: { type: "completed" as const, threadId: "thread-a", turnId: "turn" },
  };
  box.observe(message, false);
  box.observe(message, false);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(
    "回复已完成 · CodexBun",
    expect.any(String),
    true,
    box.entries()[0].id,
    false,
  );
  expect(box.entries()[0]).toMatchObject({ workspacePath: "project-a", threadId: "thread-a" });
  expect(added).toHaveBeenCalledExactlyOnceWith(box.entries()[0]);
  unsubscribe();
  box.observe({ ...message, event: { ...message.event, turnId: "another-turn" } }, true);
  expect(added).toHaveBeenCalledTimes(1);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(desktopNotifications(file, vi.fn()).preferences().enabled).toBe(true);
  expect(desktopNotifications(file, vi.fn()).resolve(box.entries()[0].id)).toEqual(
    box.entries()[0],
  );
  expect(box.resolve("untrusted-id")).toBeNull();
  const second = desktopNotifications(file, vi.fn());
  second.set({ key: "approvals", checked: false });
  expect(box.set({ key: "attention", checked: false })).toEqual({
    ...defaultDesktopNotifications,
    enabled: true,
    sound: false,
    approvals: false,
    attention: false,
  });
});
test("approval notices honor their preference and fire once per request even in the foreground", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-notify-"));
  const deliver = vi.fn(),
    box = desktopNotifications(join(root, "notifications.json"), deliver);
  box.set({ ...defaultDesktopNotifications, enabled: true, approvals: false });
  const notice = {
    workspacePath: "project-b",
    requestId: "request-b",
    event: {
      type: "commandApprovalRequested" as const,
      threadId: "thread-b",
      turnId: "turn-b",
      approvalKey: "item-b",
      itemId: "item-b",
      command: "echo fixture",
      cwd: root,
      reason: null,
      hasRuleSuggestion: false,
    },
  };
  box.observe(notice, false);
  expect(deliver).not.toHaveBeenCalled();
  expect(box.entries()[0]).toMatchObject({ workspacePath: "project-b", threadId: "thread-b" });
  box.set({ ...defaultDesktopNotifications, enabled: true });
  const next = { ...notice, event: { ...notice.event, approvalKey: "item-c" } };
  box.observe(next, true);
  box.observe(next, false);
  expect(deliver.mock.calls[0][4]).toBe(false);
  expect(deliver).toHaveBeenCalledOnce();
});

test("migrates question preferences and applies background-only completion to both delivery paths", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-notify-"));
  const file = join(root, "preferences.json");
  await writeFile(
    file,
    JSON.stringify({
      enabled: true,
      sound: false,
      attention: false,
      completed: true,
      approvals: true,
    }),
  );
  const deliver = vi.fn();
  const box = desktopNotifications(file, deliver);
  expect(box.preferences().questions).toBe(false);
  box.set({ key: "backgroundCompletion", checked: true });
  box.set({ key: "questions", checked: true });
  box.set({ key: "subagents", checked: true });
  const route = { workspacePath: "p", requestId: "request" };
  const feed = responseFeed(
    { savedPaths: () => ["p"], projectThreads: () => ({ activeThreadId: "t", threads: [] }) },
    box.preferences,
  );
  function send(event: DesktopConversationEvent["event"], focused: boolean) {
    box.observe({ ...route, event }, focused);
    feed.observe({ ...route, event }, focused);
  }
  const ids = { threadId: "t", turnId: "one" };
  send({ type: "turn", ...ids }, true);
  send({ type: "completed", ...ids }, true);
  expect(feed.snapshot().events).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
  ids.turnId = "two";
  send({ type: "turn", ...ids }, false);
  send(
    { type: "planQuestionRequested", ...ids, itemId: "q", questionKey: "q", questions: [] },
    false,
  );
  const child = { type: "subAgentCompleted" as const, ...ids, itemId: "item", childThreadId: "c" };
  send(child, false);
  send(child, false);
  box.set({ key: "subagents", checked: false });
  send({ ...child, itemId: "other" }, false);
  send({ type: "completed", ...ids }, false);
  expect(feed.snapshot().events).toEqual([
    { sequence: 1, status: "question" },
    { sequence: 2, status: "completed", subagent: true },
    { sequence: 3, status: "completed" },
  ]);
  expect(feed.snapshot(false).events).toEqual([{ sequence: 3, status: "completed" }]);
  expect(deliver).toHaveBeenCalledTimes(3);
  send({ type: "turn", ...ids, turnId: "three" }, false);
  send({ type: "error", message: "failure", confirmedFailure: true }, false);
  expect(deliver).toHaveBeenCalledTimes(3);
  expect(feed.snapshot().latest).toBe(3);
});

test("delegation notices route to the original parent and respect child and focus preferences", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-notify-"));
  const deliver = vi.fn(),
    box = desktopNotifications(join(root, "notices.json"), deliver);
  box.set({ ...defaultDesktopNotifications, enabled: true, backgroundCompletion: true });
  box.delegated("project", "original", "completed", false);
  expect(deliver).not.toHaveBeenCalled();
  box.set({ key: "subagents", checked: true });
  box.delegated("project", "original", "completed", true);
  expect(deliver).not.toHaveBeenCalled();
  for (const status of ["completed", "question", "failed", "auth"] as const) {
    box.delegated("project", "original", status, false);
    expect(box.resolve(deliver.mock.calls.at(-1)![3])).toMatchObject({
      workspacePath: "project",
      threadId: "original",
      title: expect.stringMatching(/^A2A · /),
    });
  }
  expect(deliver).toHaveBeenCalledTimes(4);
  expect(new Set(deliver.mock.calls.map((call) => call[0])).size).toBe(4);
  box.set({ key: "questions", checked: false });
  box.delegated("project", "original", "question", false);
  expect(deliver).toHaveBeenCalledTimes(4);
});
