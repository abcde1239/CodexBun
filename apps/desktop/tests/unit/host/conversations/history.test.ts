import { expect, test } from "vite-plus/test";
import { readHistory } from "@host/codex/threads/history.ts";

const threadId = "saved";
const route = { threadId, turnId: "one" };

test("restores only evidenced compaction completions and explicit assistant phases in order", () => {
  const [turn] = readHistory(threadId, [
    {
      id: route.turnId,
      status: "completed",
      items: [
        { type: "agentMessage", id: "note", text: "Working", phase: "commentary" },
        { type: "contextCompaction", id: "done", completedAtMs: 42, text: "private" },
        { type: "contextCompaction", id: "bare" },
        { type: "contextCompaction", id: "stale", startedAtMs: 43, completedAtMs: null },
        { type: "contextCompaction", id: "invalid", completedAtMs: "44", status: "completed" },
        { type: "agentMessage", id: "answer", text: "Done", phase: "final_answer" },
        { type: "agentMessage", id: "legacy", text: "Legacy text", phase: "unrecognized" },
      ],
    },
  ]);
  expect(turn.events).toStrictEqual([
    { ...route, type: "message", itemId: "note", text: "Working", phase: "commentary" },
    { ...route, type: "contextCompaction", itemId: "done", status: "completed" },
    ...["bare", "stale", "invalid"].map((itemId) => ({
      ...route,
      type: "contextCompaction",
      itemId,
      status: "unknown",
    })),
    { ...route, type: "message", itemId: "answer", text: "Done", phase: "final_answer" },
    { ...route, type: "message", itemId: "legacy", text: "Legacy text" },
  ]);
});

test("projects subsequent user messages at display-event offsets without changing resource positions", () => {
  const user = (id: string, text: string) => ({
    type: "userMessage",
    id,
    content: [{ type: "text", text }],
  });
  const [turn] = readHistory(threadId, [
    {
      id: route.turnId,
      status: "completed",
      items: [
        user("first", "First 🙂"),
        { type: "agentMessage", id: "before", text: "Before", phase: "commentary" },
        { type: "reasoning", id: "hidden", content: ["private"] },
        {
          type: "userMessage",
          id: "second",
          content: [
            {
              type: "text",
              text: "Use @calendar",
              text_elements: [{ byteRange: { start: 4, end: 13 }, placeholder: "应用：@calendar" }],
            },
          ],
        },
        { type: "agentMessage", id: "between", text: "Between", phase: "commentary" },
        user("third", "Again"),
        { type: "agentMessage", id: "final", text: "Done", phase: "final_answer" },
      ],
    },
  ]);
  expect(turn).toMatchObject({
    prompt: "First 🙂\nUse @calendar\nAgain",
    promptBreaks: [9, 23],
    promptEventOffsets: [1, 2],
    resourceLabels: [{ kind: "apps", name: "calendar", start: 13 }],
  });
  expect(turn.events.map((event) => "itemId" in event && event.itemId)).toEqual([
    "before",
    "between",
    "final",
  ]);
});

test("restores typed user references as ordered display labels, not activity or prompt text", () => {
  const skill = {
    type: "skill",
    name: "Review",
    path: String.raw`C:\private\skills\review\SKILL.md`,
    handle: "private-handle",
    capability: { token: "private-token" },
  };
  const app = { type: "mention", name: "Review", path: "app://connector_private" };
  const plugin = { type: "mention", name: "Review", path: "plugin://demo.qa@private-market" };
  const prompt = "Literal $review and @Calendar";
  const [turn, plain] = readHistory(threadId, [
    {
      id: "one",
      status: "completed",
      itemsView: "full",
      items: [
        {
          type: "userMessage",
          id: "user",
          content: [{ type: "text", text: prompt, text_elements: [] }, skill, app, plugin],
        },
        { type: "skill", id: "activity", name: "Activity only", path: skill.path },
        {
          type: "mcpToolCall",
          id: "tool",
          server: "workspace",
          tool: "lookup",
          status: "completed",
          arguments: { content: [{ ...app, name: "Tool only" }] },
        },
        {
          type: "userMessage",
          id: "steer",
          content: [
            { ...skill, path: "/different/SKILL.md" },
            { ...skill, name: "plugin-name:skill-name" },
            { ...app, name: "\u65e5\u672c Calendar" },
            { ...plugin, path: "plugin://different@other-market" },
          ],
        },
      ],
    },
    {
      id: "plain",
      status: "completed",
      items: [
        {
          type: "userMessage",
          id: "user",
          content: [{ type: "text", text: prompt, text_elements: [skill, app, plugin] }],
        },
      ],
    },
  ]);
  expect(turn).toStrictEqual({
    ...route,
    prompt,
    resourceLabels: [
      { kind: "skills", name: "Review" },
      { kind: "apps", name: "Review" },
      { kind: "plugins", name: "Review" },
      { kind: "skills", name: "plugin-name:skill-name" },
      { kind: "apps", name: "\u65e5\u672c Calendar" },
    ],
    status: "completed",
    events: [
      {
        ...route,
        itemId: "tool",
        type: "mcpToolCall",
        server: "workspace",
        tool: "lookup",
        stage: "completed",
        status: "completed",
        detail: {
          arguments: JSON.stringify({ content: [{ ...app, name: "Tool only" }] }, null, 2),
          result: undefined,
          error: undefined,
        },
      },
    ],
  });
  expect(plain).toStrictEqual({
    threadId,
    turnId: "plain",
    prompt,
    status: "completed",
    events: [],
  });
});

test("rejects unsafe reference shapes and caps unique user labels per turn", () => {
  const skill = { type: "skill", path: "/private/SKILL.md" };
  const unsafe = [
    null,
    { ...skill, name: 42 },
    ...[
      "",
      "A".repeat(97),
      " Name",
      "Name\n",
      "Name\u202e",
      "Name\ufe0f",
      "Name\tTab",
      "C:\\private",
      "C:private",
      "c:private",
      "C:/private",
      "path/private",
      "demo:skill/name",
      "demo:skill\\name",
      "demo:skill:other",
      "demo:",
      ":skill",
      "demo: skill",
      "app://connector",
      "https://example.test",
      "file:private",
      "javascript:alert",
      "<b>Name</b>",
    ].map((name) => ({ ...skill, name })),
    { type: "skill", name: "No path" },
    { ...skill, name: "Empty path", path: " " },
    { ...skill, type: "app", name: "Wrong type", path: "app://connector" },
    { type: "mention", name: "plugin-name:skill-name", path: "app://connector" },
    ...[
      "plugin://example",
      "plugin://example@catalog?app=com.example",
      "plugin://example@catalog#fragment",
      "plugin://example@catalog/path",
      "plugin://../example@catalog",
      "plugin://ex..ample@catalog",
      "plugin://ex%41mple@catalog",
      "plugin://example@catalog.with.dots",
      "plugin://example@catalog\n",
      `plugin://${"x".repeat(250)}@catalog`,
      "skill://example",
      "https://example.test",
      "App://connector",
      "app://",
      "app://connector/path",
      "app://connector?query",
      "app://connector\n",
    ].map((path) => ({
      type: "mention",
      name: "Not an app",
      path,
    })),
  ];
  const boundary = "A".repeat(96);
  const names = [boundary, ...Array.from({ length: 20 }, (_, index) => `Skill ${index}`)];
  const [rejected, bounded] = readHistory(threadId, [
    { id: "rejected", items: [{ type: "userMessage", id: "invalid", content: unsafe }] },
    {
      id: "bounded",
      items: [
        { type: "userMessage", id: "first", content: [{ ...skill, name: boundary }] },
        {
          type: "userMessage",
          id: "rest",
          content: [...unsafe, ...names.map((name) => ({ ...skill, name }))],
        },
      ],
    },
  ]);
  expect(rejected).not.toHaveProperty("resourceLabels");
  expect(bounded).toStrictEqual({
    threadId,
    turnId: "bounded",
    prompt: "",
    resourceLabels: names.slice(0, 16).map((name) => ({ kind: "skills", name })),
    status: "unknown",
    events: [],
  });
});

test("restores only display text, ordered command snapshots and file diffs from full history", () => {
  const turns = [
    {
      id: "one",
      status: "completed",
      durationMs: 1250,
      itemsView: "full",
      items: [
        {
          type: "userMessage",
          id: "u",
          content: [
            { type: "text", text: "review", text_elements: [] },
            { type: "image", url: "data:image/png;base64,iVBORw0KGgo=" },
            { type: "localImage", path: "private.png" },
            { type: "text", text: "these changes", text_elements: [] },
          ],
        },
        {
          type: "commandExecution",
          id: "c",
          cwd: "/project",
          command: "test",
          status: "failed",
          aggregatedOutput: "failure",
          exitCode: 5,
        },
        { type: "mcpToolCall", id: "tool", arguments: { token: "private" } },
        { type: "reasoning", id: "reason", content: ["private"] },
        { type: "agentMessage", id: "a", text: "summary", questions: [{ action: "private" }] },
        {
          type: "agentMessage",
          id: "hidden",
          text: "private",
          moderation: { moderated: true, display: { mode: "hide" } },
        },
        {
          type: "fileChange",
          id: "f",
          status: "declined",
          changes: [{ path: "a.ts", diff: "@@", kind: { type: "update", move_path: "b.ts" } }],
        },
        { type: "fileApprovalRequested", approvalKey: "stale", changes: [] },
      ],
    },
    {
      id: "two",
      status: "inProgress",
      durationMs: 20,
      items: [{ type: "fileChange", id: "f", status: "inProgress", changes: [] }],
    },
  ];
  expect(readHistory(threadId, turns)).toStrictEqual([
    {
      ...route,
      prompt: "review\nthese changes",
      imageCount: 2,
      imageAttachments: [
        { index: 0, name: "附件 1", url: "data:image/png;base64,iVBORw0KGgo=" },
        { index: 1, name: "private.png" },
      ],
      status: "completed",
      durationMs: 1250,
      events: [
        {
          type: "commandCompleted",
          ...route,
          itemId: "c",
          cwd: "/project",
          command: "test",
          status: "failed",
          aggregatedOutput: "failure",
          exitCode: 5,
        },
        { type: "message", ...route, itemId: "a", text: "summary" },
        {
          type: "fileChange",
          ...route,
          itemId: "f",
          status: "declined",
          stage: "completed",
          changes: [{ path: "a.ts", diff: "@@", operation: "update", movePath: "b.ts" }],
        },
      ],
    },
    {
      threadId,
      turnId: "two",
      prompt: "",
      status: "unknown",
      events: [
        {
          type: "fileChange",
          threadId,
          turnId: "two",
          itemId: "f",
          status: "inProgress",
          stage: "started",
          changes: [],
        },
      ],
    },
  ]);
});

test("restores ordered MCP snapshots and retains failures without leaking unsafe labels", () => {
  const item = {
    type: "mcpToolCall",
    server: "cache.v2",
    tool: "r".repeat(128),
    arguments: { token: "private-argument" },
    error: { message: "private-error" },
    result: { content: [{ uri: "file:///private-result" }], _meta: { key: "private" } },
    mcpAppResourceUri: "ui://private-resource",
    mcpAppUi: { resourceUri: "ui://private-app" },
    appContext: { secret: "private-context" },
    readOnlyHint: true,
  };
  const [turn] = readHistory(threadId, [
    {
      id: route.turnId,
      status: "failed",
      items: [
        { ...item, id: "failed", status: "failed" },
        { type: "agentMessage", id: "message", text: "between calls" },
        { ...item, id: "future", status: "future-private-status" },
        { ...item, id: "in-flight", status: "inProgress" },
        { ...item, id: "completed", status: "completed" },
        { ...item, id: "missing-status" },
        { ...item, id: "oversize", tool: "r".repeat(129), status: "failed" },
        { ...item, id: "url", server: "https://private.example", status: "failed" },
        { ...item, id: "non-ascii", server: "cache-\u79c1", status: "failed" },
        { type: "mcpToolCall", id: "missing-labels", status: "failed" },
      ],
    },
  ]);
  const display = {
    type: "mcpToolCall",
    resources: [{ uri: "ui://private-app", name: "工具交互界面", app: true }],
    ...route,
    server: item.server,
    tool: item.tool,
    detail: {
      arguments: JSON.stringify({ token: "[已隐藏]" }, null, 2),
      error: JSON.stringify(item.error, null, 2),
      result: JSON.stringify(item.result, null, 2),
    },
  };
  expect(turn).toStrictEqual({
    ...route,
    prompt: "",
    status: "failed",
    events: [
      { ...display, itemId: "failed", stage: "completed", status: "failed" },
      { type: "message", ...route, itemId: "message", text: "between calls" },
      { ...display, itemId: "future", stage: "completed", status: "unknown" },
      { ...display, itemId: "in-flight", stage: "started", status: "inProgress" },
      { ...display, itemId: "completed", stage: "completed", status: "completed" },
      { ...display, itemId: "missing-status", stage: "completed", status: "unknown" },
      { ...display, itemId: "oversize", tool: "tool", stage: "completed", status: "failed" },
      { ...display, itemId: "url", server: "MCP", stage: "completed", status: "failed" },
      { ...display, itemId: "non-ascii", server: "MCP", stage: "completed", status: "failed" },
      {
        type: "mcpToolCall",
        ...route,
        itemId: "missing-labels",
        server: "MCP",
        tool: "tool",
        stage: "completed",
        status: "failed",
      },
    ],
  });
});

test("does not invent success for unrecognized outcomes or discard failed turns without display items", () => {
  expect(
    readHistory(
      threadId,
      ["failed", "futureStatus"].map((status) => ({ id: status, status, items: [] })),
    ),
  ).toEqual([
    { threadId, turnId: "failed", prompt: "", status: "failed", events: [] },
    { threadId, turnId: "futureStatus", prompt: "", status: "unknown", events: [] },
  ]);
});

test("restores only valid terminal durations without deriving them from timestamps", () => {
  const turns = [
    { id: "interrupted", status: "interrupted", items: [], durationMs: 0 },
    { id: "failed", status: "failed", items: [], durationMs: Number.MAX_SAFE_INTEGER },
    { id: "missing", status: "completed", items: [], startedAt: 10, completedAt: 12 },
    ...[null, -1, 1.25, "12", Number.MAX_SAFE_INTEGER + 1].map((durationMs, index) => ({
      id: `invalid-${index}`,
      status: "completed",
      items: [],
      durationMs,
    })),
  ];
  expect(readHistory(threadId, turns)).toStrictEqual(
    turns.map(({ id: turnId, status }, index) => ({
      threadId,
      turnId,
      prompt: "",
      status,
      ...(index === 0
        ? { durationMs: 0 }
        : index === 1
          ? { durationMs: Number.MAX_SAFE_INTEGER }
          : {}),
      ...(turnId === "missing" ? { startedAtMs: 10_000 } : {}),
      events: [],
    })),
  );
});

test("rejects ambiguous identities or missing item collections rather than showing a partial timeline", () => {
  const item = { id: "x", type: "agentMessage", text: "snapshot" };
  const turn = { id: "t", items: [item] };
  for (const invalid of [[turn, turn], [{ ...turn, items: [item, item] }], [{ id: "t" }], [null]]) {
    expect(() => readHistory(threadId, invalid)).toThrow();
  }
});
