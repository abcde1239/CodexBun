import { afterEach, expect, test } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planProgressStore } from "@host/codex/turns/planProgressStore.ts";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";
let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});
test("restores only an observed exact project/thread/turn plan and preserves unfinished steps", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-plan-store-"));
  const file = join(root, "plans.sqlite");
  const store = planProgressStore(file);
  store.observe({
    workspacePath: "project-a",
    requestId: "request",
    event: {
      type: "toolDetail",
      toolType: "planProgress",
      itemId: "plan-progress:turn",
      threadId: "thread",
      turnId: "turn",
      title: "计划进度",
      text: "",
      status: "inProgress",
      steps: [
        { step: "检查", status: "completed" },
        { step: "实现", status: "inProgress" },
      ],
    },
  });
  const turns: RestoredTurn[] = [
    { threadId: "thread", turnId: "turn", prompt: "work", status: "completed", events: [] },
  ];
  const restored = planProgressStore(file).restore("project-a", turns);
  expect(restored[0].events[0]).toMatchObject({
    type: "toolDetail",
    status: "inProgress",
    steps: [
      { step: "检查", status: "completed" },
      { step: "实现", status: "inProgress" },
    ],
  });
  expect(store.restore("project-b", turns)[0].events).toEqual([]);
  expect(store.restore("project-a", [{ ...turns[0], turnId: "other" }])[0].events).toEqual([]);
});
test("a restarted store restores the plan after the complete preceding item, before later items", async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-plan-order-"));
  const file = join(root, "plans.sqlite"),
    store = planProgressStore(file);
  const route = { threadId: "thread", turnId: "turn" };
  const before = { type: "message" as const, ...route, itemId: "before", text: "first" };
  store.observe({ workspacePath: "project", requestId: "request", event: before });
  const update: DesktopConversationEvent = {
    workspacePath: "project",
    requestId: "request",
    event: {
      type: "toolDetail",
      ...route,
      itemId: "plan",
      toolType: "planProgress",
      title: "plan",
      text: "",
      status: "inProgress",
      steps: [{ step: "work", status: "inProgress" }],
    },
  };
  store.observe(update);
  const after = { ...before, itemId: "after", text: "last" };
  store.observe({ ...update, event: after });
  store.observe(update);
  const turns: RestoredTurn[] = [
    {
      ...route,
      prompt: "",
      status: "completed",
      events: [before, { ...before, text: "more" }, after],
    },
  ];
  const result = planProgressStore(file).restore("project", turns)[0].events;
  expect(result.map((event) => ("itemId" in event ? event.itemId : ""))).toEqual([
    "before",
    "before",
    "plan-progress:turn",
    "after",
  ]);
  expect(result[2]).not.toHaveProperty("restoredPlacement");
  const missing = planProgressStore(file).restore("project", [{ ...turns[0], events: [after] }])[0]
    .events;
  expect(missing.at(-1)).toHaveProperty("restoredPlacement", "unknown");
});
