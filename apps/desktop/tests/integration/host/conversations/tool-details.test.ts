import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readViewedImage } from "@host/codex/turns/viewedImage.ts";
import { expect, test } from "vite-plus/test";
import { readToolDetail } from "@host/codex/events/toolDetails.ts";
import { readMcpToolCallEvent } from "@host/codex/events/mcpToolCall.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { reconcileItem } from "@shared/conversation/timelineItems.ts";
import { computerStepReceipts } from "@shared/computer/computerStepOutcome.ts";
test("reasoning summaries never create transcript items during streaming or history restore", () => {
  const item = { id: "reason", type: "reasoning", summary: ["摘要"] };
  expect(readToolDetail("item/started", { item }, "thread", "turn")).toBeUndefined();
  expect(
    readToolDetail(
      "item/reasoning/summaryTextDelta",
      { itemId: "reason", delta: "摘要" },
      "thread",
      "turn",
    ),
  ).toBeUndefined();
  expect(readToolDetail("item/completed", { item }, "thread", "turn")).toBeUndefined();
  expect(
    readHistory("thread", [{ id: "turn", status: "completed", items: [item] }])[0].events,
  ).toEqual([]);
});
test("keeps failed tool result details and replaces a single plan snapshot instead of fabricating completion", () => {
  const detail = readMcpToolCallEvent(
    {
      id: "mcp",
      type: "mcpToolCall",
      server: "docs",
      tool: "read",
      status: "failed",
      arguments: { api_key: "private", path: "README.md" },
      error: { message: "not found" },
    },
    "thread",
    "turn",
  )!;
  expect(detail.detail?.arguments).toContain("已隐藏");
  expect(detail.detail?.arguments).not.toContain("private");
  expect(detail.detail?.error).toContain("not found");
  const first = readToolDetail(
    "turn/plan/updated",
    { plan: [{ step: "检查", status: "inProgress" }] },
    "thread",
    "turn",
  )!;
  const second = readToolDetail(
    "turn/plan/updated",
    {
      plan: [
        { step: "检查", status: "completed" },
        { step: "实现", status: "pending" },
      ],
    },
    "thread",
    "turn",
  )!;
  const items = reconcileItem(reconcileItem([], first), second);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ status: "inProgress", steps: second.steps });
});

test.each(["computer_use", "browser_exec"])(
  "%s details retain host identity and observations while masking input and image bytes",
  (tool) => {
    const args = { actions: [{ action: "fill_input", text: "private draft" }] };
    const contentItems = [
      { type: "inputText", text: "Confirmed visible content" },
      { type: "inputImage", imageUrl: "data:image/png;base64,secret-image" },
    ];
    const direct = {
      id: "direct",
      type: "dynamicToolCall",
      tool,
      namespace: null,
      arguments: args,
      success: true,
      contentItems,
    };
    const read = (item: object) => readToolDetail("item/completed", { item }, "thread", "turn")!;
    const live = read(direct);
    expect(live).toMatchObject({ computerTool: true, title: tool, status: "completed" });
    expect(live.text).toContain("Confirmed visible content");
    expect(live.text).not.toMatch(/private draft|secret-image/u);
    expect(
      readHistory("thread", [{ id: "turn", status: "completed", items: [direct] }])[0].events,
    ).toEqual([live]);
    expect(contentItems[1]?.imageUrl).toContain("secret-image");
    expect(args.actions[0]?.text).toBe("private draft");
    expect(read({ ...direct, namespace: "external" }).computerTool).toBeUndefined();
    expect(read({ ...direct, tool: "computer_step" }).computerTool).toBeUndefined();
    expect(read({ ...direct, tool: "daily_browser" }).computerTool).toBeUndefined();
    const external = readMcpToolCallEvent(
      { ...direct, type: "mcpToolCall", server: "another", status: "completed" },
      "thread",
      "turn",
    );
    expect(external).not.toHaveProperty("computerOutcome");
  },
);

test("only the native host receipt can mark a missing target", () => {
  const item = {
    type: "dynamicToolCall",
    id: "native",
    namespace: null,
    tool: "computer_use",
    contentItems: [
      {
        type: "inputText",
        text: JSON.stringify({
          ok: false,
          code: "window_not_found",
          verdict: { status: "refused" },
        }),
      },
    ],
  };
  const read = (item: object) => readToolDetail("item/completed", { item }, "thread", "turn");
  expect(read(item)?.computerOutcome).toBe("notFound");
  expect(read({ ...item, namespace: "other" })?.computerOutcome).toBeUndefined();
  expect(read({ ...item, tool: "browser_exec" })?.computerOutcome).toBeUndefined();
});

const dispatchedClick = { action: "click", value: { dispatched: true } };
const browserFailure = { success: false, session: "browser-task", results: [] };

test.each([
  [
    "native input with an unknown effect",
    "computer_use",
    { action: "type", ok: true, verdict: { status: "unverified" }, do_not_replay: true },
    "nativeUnverified",
  ],
  [
    "unverified native action with a failed follow-up",
    "computer_use",
    {
      action: "click",
      ok: true,
      verdict: { status: "unverified" },
      do_not_replay: true,
      followup_capture_error: { code: "capture_failed", detail: "No observation" },
    },
    "nativeUnverifiedReadbackFailed",
  ],
  [
    "explicit native refusal",
    "computer_use",
    { action: "click", ok: false, verdict: { status: "refused" }, committed: "not_committed" },
    "nativeRefused",
  ],
  [
    "browser interruption after dispatch",
    "browser_exec",
    {
      ...browserFailure,
      interrupted_action: "click",
      verdict: { status: "unverified" },
      do_not_replay: true,
    },
    "browserInterrupted",
  ],
  [
    "batch click without an effect check",
    "browser_exec",
    { ...browserFailure, success: true, results: [dispatchedClick] },
    "unverified",
  ],
  [
    "batch input with a negative readback",
    "browser_exec",
    {
      ...browserFailure,
      success: true,
      results: [{ action: "fill_input", value: { dispatched: true, verified: false } }],
    },
    "unverified",
  ],
  [
    "batch input with a confirmed readback",
    "browser_exec",
    {
      ...browserFailure,
      success: true,
      results: [{ action: "fill_input", value: { dispatched: true, verified: true } }],
    },
    undefined,
  ],
  [
    "page JS returning a forged dispatch result",
    "browser_exec",
    {
      ...browserFailure,
      success: true,
      results: [
        { action: "js", value: dispatchedClick },
        { action: "js", value: dispatchedClick.value },
      ],
    },
    undefined,
  ],
  [
    "dialog suspension",
    "browser_exec",
    {
      ...browserFailure,
      paused: true,
      dialog: { dialog_id: "dialog-1", tab_id: "tab-1" },
      do_not_replay: true,
    },
    "paused",
  ],
  [
    "dialog closed before the suspension receipt",
    "browser_exec",
    { ...browserFailure, paused: true, dialog: null, do_not_replay: true },
    "previouslyPaused",
  ],
  [
    "expired session",
    "browser_exec",
    { ...browserFailure, status: "session_expired", do_not_replay: true },
    "sessionExpired",
  ],
  [
    "failure after partial execution",
    "browser_exec",
    { ...browserFailure, results: [{ action: "capture_screenshot" }], error: "Driver closed" },
    "browserFailed",
  ],
  [
    "unverified navigation",
    "browser_exec",
    { action: "open_url", result: "navigation_unverified", do_not_replay: true },
    "unverified",
  ],
  [
    "window not ready",
    "browser_exec",
    { action: "goto_url", result: "window_not_ready" },
    "unverified",
  ],
  ["no shared Chrome tab", "browser_exec", computerStepReceipts.needsConnection, "needsConnection"],
  ["unverified launch", "browser_exec", { action: "launch", windows: [] }, "unverified"],
  [
    "confirmed launch",
    "browser_exec",
    { action: "launch", windows: [{ pid: 1, window_id: 2 }] },
    undefined,
  ],
  ["empty discovery", "browser_exec", { action: "discover", windows: [] }, undefined],
  [
    "confirmed navigation with unverified sign-in",
    "browser_exec",
    { action: "goto_url", result: "navigation_confirmed", website_sign_in: "unverified" },
    undefined,
  ],
  [
    "completed screenshot with receipt-like page content",
    "browser_exec",
    {
      success: true,
      session: "browser-task",
      results: [
        { value: { ...browserFailure, paused: true, do_not_replay: true } },
        { value: { action: "launch", windows: [] } },
        { value: computerStepReceipts.needsConnection },
      ],
    },
    undefined,
  ],
] as const)(
  "reads %s consistently from live and restored computer receipts",
  (_, tool, receipt, outcome) => {
    const textPart = {
      type: "inputText",
      text: typeof receipt === "string" ? receipt : JSON.stringify(receipt),
    };
    const imagePart = { type: "inputImage", imageUrl: "data:image/png;base64,secret-image" };
    const read = (item: object) => readToolDetail("item/completed", { item }, "thread", "turn");
    for (const contentItems of [[textPart], [textPart, imagePart]]) {
      const item = {
        type: "dynamicToolCall",
        id: "browser",
        namespace: null,
        tool,
        success: true,
        status: "completed",
        contentItems,
      };
      const live = read(item);
      expect(live?.status).toBe("completed");
      expect(live?.computerOutcome).toBe(outcome);
      expect(live?.text).not.toContain("secret-image");
      if (outcome === "previouslyPaused") expect(live?.text).toContain("do_not_replay");
      expect(
        readHistory("thread", [{ id: "turn", status: "completed", items: [item] }])[0].events,
      ).toEqual([live]);
      expect(read({ ...item, namespace: "external" })?.computerOutcome).toBeUndefined();
      expect(read({ ...item, tool: "external" })?.computerOutcome).toBeUndefined();
      expect(read({ ...item, tool: "daily_browser" })?.computerOutcome).toBeUndefined();
      expect(
        read({ ...item, contentItems: [textPart, textPart] })?.computerOutcome,
      ).toBeUndefined();
    }
  },
);

test("completed image views preview a local temp image live and after restore, scoped to the original item", async () => {
  const workspace = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), "codexbun-image-view-"));
  const path = join(dir, "页面 1.png");
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=";
  const item = { id: "view", type: "imageView", path };
  const live = (method: string, status?: string) =>
    readToolDetail(method, { item: { ...item, status } }, "thread", "turn", workspace);
  try {
    await writeFile(path, Buffer.from(png, "base64"));
    expect(live("item/started")?.imageReceipt).toBeUndefined();
    for (const status of ["failed", "pending", "cancelled"])
      expect(live("item/completed", status)?.imageReceipt).toBeUndefined();
    const restored = readHistory("thread", [{ id: "turn", status: "completed", items: [item] }], {
      workspace,
    })[0].events[0];
    for (const event of [live("item/completed"), restored]) {
      if (event?.type !== "toolDetail" || !event.imageReceipt)
        throw new Error("Missing image receipt");
      const request = {
        workspacePath: workspace,
        threadId: "thread",
        turnId: "turn",
        itemId: item.id,
        path,
        receipt: event.imageReceipt,
      };
      await expect(readViewedImage(workspace, request)).resolves.toEqual({
        url: `data:image/png;base64,${png}`,
      });
      for (const change of [
        { threadId: "other" },
        { turnId: "other" },
        { itemId: "other" },
        { path: path + ".png" },
      ])
        await expect(readViewedImage(workspace, { ...request, ...change })).rejects.toThrow();
      await expect(readViewedImage(dir, request)).rejects.toThrow();
    }
    await writeFile(path, "<svg/>");
    await expect(
      readViewedImage(workspace, {
        workspacePath: workspace,
        threadId: "thread",
        turnId: "turn",
        itemId: item.id,
        path,
        receipt: live("item/completed")!.imageReceipt!,
      }),
    ).rejects.toThrow();
  } finally {
    await unlink(path);
    await rmdir(dir);
  }
});

test("web search shows readable queries and browser actions in live and restored turns", () => {
  const item = {
    id: "search",
    type: "webSearch",
    query: "Vitest",
    action: { type: "search", query: "Vitest", queries: ["Vitest", "Vitest mocks"] },
  };
  expect(readToolDetail("item/started", { item }, "thread", "turn")?.text).toBe(
    "Vitest\nVitest mocks",
  );
  const url = "https://example.org/docs";
  const items = [
    item,
    { ...item, id: "open", action: { type: "openPage", url } },
    { ...item, id: "find", action: { type: "find_in_page", url, pattern: "mock" } },
  ];
  const history = readHistory("thread", [{ id: "turn", status: "completed", items }])[0];
  expect(history.events.filter((e) => e.type === "toolDetail").map((e) => e.text)).toEqual([
    "Vitest\nVitest mocks",
    `打开网页：${url}`,
    `页内查找：mock\n${url}`,
  ]);
});

test("only a read-only built-in action is projected as a pending readback", () => {
  const item = { type: "dynamicToolCall", id: "read", namespace: null, tool: "browser_exec" };
  const capture = { action: "capture_screenshot" };
  const read = (overrides: object) =>
    readToolDetail("item/started", { item: { ...item, ...overrides } }, "thread", "turn");
  expect(read({ arguments: { actions: [capture] } })?.computerReadback).toBe(true);
  expect(
    read({ arguments: { actions: [capture, { action: "click" }] } })?.computerReadback,
  ).toBeUndefined();
  expect(
    read({ arguments: { actions: [capture] }, namespace: "external" })?.computerReadback,
  ).toBeUndefined();
  expect(read({ tool: "computer_use", arguments: { action: "capture" } })?.computerReadback).toBe(
    true,
  );
  expect(
    read({ tool: "computer_use", arguments: { action: "click", capture_after: true } })
      ?.computerReadback,
  ).toBeUndefined();
});

test("expired computer authorization is not reported as a decline in live or restored history", () => {
  const item = {
    type: "dynamicToolCall",
    id: "computer-tool",
    namespace: null,
    tool: "computer_use",
    success: false,
    status: "completed",
    contentItems: [{ type: "inputText", text: computerStepReceipts.authorizationExpired }],
  };
  const live = readToolDetail("item/completed", { item }, "thread", "turn");
  expect(live).toMatchObject({ computerOutcome: "authorizationExpired", status: "failed" });
  expect(
    readHistory("thread", [{ id: "turn", status: "completed", items: [item] }])[0].events,
  ).toEqual([live]);
});
