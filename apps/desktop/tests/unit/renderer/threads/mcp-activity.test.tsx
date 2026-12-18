// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import type {
  ConversationEvent,
  DesktopConversationEvent,
  RestoredTurn,
} from "@shared/conversation/conversation";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
}));

const workspacePath = "D:\\示例项目";
const route = { threadId: "thread", turnId: "turn" };
type McpEvent = Extract<ConversationEvent, { type: "mcpToolCall" }>;
const started: McpEvent = {
  ...route,
  type: "mcpToolCall",
  stage: "started",
  itemId: "search",
  server: "docs",
  tool: "search",
  status: "inProgress",
};
const payloads = {
  arguments: { token: "hidden-argument" },
  result: { content: "hidden-result" },
  error: { message: "hidden-error" },
};

let container: HTMLDivElement;
let root: Root;
const rows = (scope: ParentNode = container) => [
  ...scope.querySelectorAll<HTMLDetailsElement>("details[data-mcp-id]"),
];
const summaryOf = (row: Element) => row.querySelector<HTMLElement>(":scope > summary");
const summaryText = (row: Element) => summaryOf(row)?.textContent;
const status = (row: Element) =>
  summaryOf(row)
    ?.querySelector(".command-activity-state")
    ?.textContent?.replace(/^\s*·\s*/, "");

beforeEach(() => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  ({ container, root } = createRendererRoot());
});
afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await removeRendererRoot(root, container);
  vi.unstubAllGlobals();
});

async function openHistory(turns: RestoredTurn[]) {
  vi.mocked(getConversationHistory).mockResolvedValue(turns);
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
}

async function submit() {
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
  const form = container.querySelector("form")!;
  const editor = form.querySelector("textarea")!;
  await act(async () => {
    editTextarea(editor, "检查文件。");
    form.requestSubmit();
  });
  const { requestId } = vi.mocked(submitMessage).mock.lastCall![0];
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  return (event: DesktopConversationEvent["event"]) =>
    act(async () => receive({ workspacePath, requestId, event }));
}

test("keeps the same MCP row in arrival order without absorbing approvals or exposing payloads", async () => {
  await openHistory([]);
  const emit = await submit();
  await emit({ ...route, type: "turn" });
  await emit(started);
  const [first] = rows();
  expect(status(first)).toBe("调用工具中");
  await emit({ ...route, type: "message", itemId: "reply", text: "中间答复" });
  await emit({ ...started, itemId: "later", tool: "read" });
  await emit({
    ...route,
    type: "fileApprovalRequested",
    itemId: "write",
    approvalKey: "approval",
    changes: [],
    reason: null,
  });
  const failure = { ...started, ...payloads, stage: "completed", status: "failed" } as const;
  await emit(failure);
  await emit(failure);
  await emit(started); // A delayed start may not resurrect a completed failure.
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toBe(first);
  expect(summaryText(first)).toBe("docs / search");
  expect(first.open).toBe(false);
  expect(first.parentElement?.nextElementSibling?.textContent).toBe("中间答复");
  expect(first.parentElement?.nextElementSibling?.nextElementSibling?.firstElementChild).toBe(
    rows()[1],
  );
  expect(container.querySelector(".file-approval")).not.toBeNull();
  expect(first.matches(":not([tabindex], [role], [aria-live])")).toBe(true);
  expect(first.querySelector("button, a, details, [tabindex], [role], [aria-live]")).toBeNull();
  expect(first.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(container.innerHTML).not.toMatch(/hidden-(argument|result|error)/);
  await act(async () => summaryOf(first)!.click());
  expect(first.open).toBe(true);
  expect(first.querySelector(".command-activity-detail")?.textContent).toBe("失败暂无详细输出。");
  expect(container.innerHTML).not.toMatch(/hidden-(argument|result|error)/);
});

test.each([
  { type: "completed", ...route },
  { type: "interrupted", ...route },
  { type: "error", message: "回复失败" },
] as const)(
  "an unfinished MCP item becomes unknown when its live turn ends with $type",
  async (end) => {
    await openHistory([]);
    const emit = await submit();
    await emit({ ...route, type: "turn" });
    await emit(started);
    const [row] = rows();
    expect(status(row)).toBe("调用工具中");
    await emit(end);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toBe(row);
    expect(status(row)).toBeUndefined();
    expect(row.querySelector(".command-activity-detail .command-activity-state")?.textContent).toBe(
      "状态未知",
    );
  },
);

test("restores MCP rows in mixed runs without merging adjacent turns", async () => {
  const completed = { ...started, stage: "completed", status: "completed" } as const;
  const unknown = { ...completed, itemId: "other", status: "unknown" } as const;
  const command = (itemId: string): ConversationEvent => ({
    ...route,
    type: "commandCompleted",
    itemId,
    command: "Get-ChildItem",
    cwd: workspacePath,
    status: "completed",
    aggregatedOutput: "",
    exitCode: 0,
  });
  await openHistory([
    {
      ...route,
      status: "completed",
      prompt: "第一轮",
      events: [command("before"), started, completed, command("after"), unknown],
    },
    {
      ...route,
      turnId: "second",
      status: "completed",
      prompt: "第二轮",
      events: [{ ...started, turnId: "second", tool: "restored-without-end" }],
    },
  ]);
  const [firstTurn, secondTurn] = container.querySelectorAll(".chat-turn");
  expect(rows(firstTurn).map(summaryText)).toEqual(["docs / search", "docs / search"]);
  expect(rows(secondTurn).map(summaryText)).toEqual(["docs / restored-without-end"]);
  const group = firstTurn.querySelector<HTMLDetailsElement>("[data-tool-activity-group]")!;
  expect(group.open).toBe(false);
  expect(summaryText(group)).toBe("4 项工具活动");
  const body = group.querySelector(".command-activity-body")!;
  expect(
    [...body.children].map((row) => row.getAttribute("data-command-id") ?? summaryText(row)),
  ).toEqual(["before", "docs / search", "after", "docs / search"]);
  expect(secondTurn.querySelector("[data-tool-activity-group]")).toBeNull();
});

test("live and restored timelines group failed commands in order and separate failed files and MCP calls", async () => {
  await openHistory([]);
  const emit = await submit();
  await emit({ ...route, type: "turn" });
  const file = {
    ...route,
    type: "fileChange",
    stage: "started",
    status: "inProgress",
    itemId: "shared",
    changes: [] as [],
  } as const satisfies ConversationEvent;
  const command = {
    ...route,
    type: "commandStarted",
    itemId: "shared",
    command: "Get-ChildItem",
    cwd: workspacePath,
    status: "inProgress",
    aggregatedOutput: null,
    exitCode: null,
  } as const satisfies ConversationEvent;
  const failedMcp = { ...started, stage: "completed", status: "failed" } as const;
  const failedFile = { ...file, stage: "completed", status: "failed" } as const;
  const failedCommand = {
    ...command,
    type: "commandCompleted",
    status: "completed", // Nonzero exit, not the reported status, establishes failure.
    exitCode: 9,
  } as const;
  const nextCommand = { ...failedCommand, itemId: "next", command: "Get-Date", exitCode: 0 };
  const delta = {
    ...route,
    type: "commandOutputDelta",
    itemId: "shared",
    delta: "fixture output",
  } as const;
  const reply = { ...route, type: "message", itemId: "reply", text: "工具后回复" } as const;
  const missing = { ...started, itemId: "missing", tool: "pending" } as const;
  const group = () => container.querySelector<HTMLDetailsElement>("[data-tool-activity-group]")!;
  const edit = () => container.querySelector<HTMLDetailsElement>("[data-file-change-id]")!;
  const focused = (node: Element) => summaryOf(node)!;

  await emit(file);
  edit().open = true;
  await act(async () => focused(edit()).focus());
  await emit(started);
  expect(group().open).toBe(true);
  expect(edit().open).toBe(true);
  expect(document.activeElement).toBe(focused(edit()));
  await emit(command);
  await emit(delta);
  expect(
    [...group().querySelector(".command-activity-body")!.children].map((node) =>
      node.hasAttribute("data-file-change-id")
        ? "file"
        : node.hasAttribute("data-mcp-state")
          ? "mcp"
          : node.getAttribute("data-command-id"),
    ),
  ).toEqual(["file", "mcp", "shared"]);
  await emit(nextCommand);
  await emit(reply);
  await emit(missing);
  await emit(failedFile);
  expect(edit().open).toBe(true);
  expect(document.activeElement).toBe(focused(edit()));
  expect(edit().parentElement?.parentElement?.className).toBe("chat-turn");
  await emit(failedCommand);
  await emit(failedMcp);
  await emit(started); // No resurrection or reordering from a delayed start.
  await emit({ ...route, type: "completed" });

  function settledTimeline() {
    return [...container.querySelectorAll(".chat-turn > .chat-turn-fold-row > *")].flatMap(
      (row) => {
        if (row.matches("details.command-activity:not(.command-activity-item)"))
          return [
            summaryText(row),
            ...Array.from(
              row.querySelectorAll("[data-command-id] > summary"),
              (summary) => summary.textContent,
            ),
          ];
        if (row.matches("[data-file-change-id], [data-command-id], [data-mcp-id]"))
          return [summaryText(row)];
        if (row.matches(".chat-reply")) return [row.textContent];
        return [];
      },
    );
  }
  const live = settledTimeline();
  expect(live).toEqual([
    "文件变更（0）",
    "docs / search",
    "运行了命令",
    "Get-ChildItem",
    "Get-Date",
    "工具后回复",
    "docs / pending",
  ]);
  expect(container.querySelector("[data-command-state='failed'] pre")?.textContent).toBe(
    delta.delta,
  );
  vi.mocked(getConversationHistory).mockResolvedValue([
    {
      ...route,
      status: "completed",
      prompt: "检查文件。",
      events: [
        file,
        started,
        command,
        delta,
        nextCommand,
        reply,
        missing,
        failedFile,
        failedCommand,
        failedMcp,
      ],
    },
  ]);
  // Reopen through a fresh Chat mount so the saved events drive the reducer.
  await act(async () => root.render(null));
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  expect(settledTimeline()).toEqual(live);
  expect(container.querySelector("[data-command-state='failed'] pre")?.textContent).toBe(
    delta.delta,
  );
});

test("moves focus to the failure when the last MCP-only disclosure disappears", async () => {
  await openHistory([]);
  const emit = await submit();
  await emit({ ...route, type: "turn" });
  await emit(started);
  await emit({ ...started, itemId: "other", tool: "read" });
  const summary = container.querySelector<HTMLElement>("[data-tool-activity-group] > summary")!;
  expect(summary.querySelector(".command-activity-title")?.textContent).toBe("调用工具中");
  expect(summary.querySelector("svg.command-activity-icon path")?.getAttribute("d")).toBe(
    rows()[0].querySelector("svg path")?.getAttribute("d"),
  );
  await act(async () => summary.focus());
  expect(document.activeElement).toBe(summary);
  await emit({ ...started, stage: "completed", status: "failed" });
  expect(container.querySelector("[data-tool-activity-group]")).toBeNull();
  const [failure] = rows();
  expect(summaryText(failure)).toBe("docs / search");
  expect(failure.open).toBe(false);
  expect(document.activeElement).toBe(summaryOf(failure));
  expect(failure.hasAttribute("tabindex")).toBe(false);
  expect(failure.querySelector("button, a")).toBeNull();
});

test("failed MCP details use one command panel and retain its expanded state after regrouping", async () => {
  await openHistory([]);
  const emit = await submit();
  await emit({ ...route, type: "turn" });
  const call = {
    ...started,
    server: "chrome-devtools",
    tool: "new_page",
    detail: { arguments: '{"timeout":25000}' },
  };
  await emit(call);
  const card = () => container.querySelector<HTMLDetailsElement>("[data-mcp-id='search']")!;
  expect(card().open).toBe(false);
  expect(
    card().querySelector("summary.command-activity-preview .command-activity-chevron"),
  ).toBeTruthy();
  await act(async () => card().querySelector("summary")!.click());
  card().querySelector<HTMLElement>(".command-activity-transcript")!.focus();
  await emit({ ...started, itemId: "other" });
  expect(card().open).toBe(true);
  await emit({
    ...call,
    stage: "completed",
    status: "failed",
    detail: { ...call.detail, result: "null", error: '{"message":"user rejected MCP tool call"}' },
  });
  expect(card().open).toBe(true);
  expect(card().querySelectorAll(":scope > .command-activity-detail")).toHaveLength(1);
  expect(
    [...card().querySelectorAll(".command-activity-transcript")].map((el) =>
      el.getAttribute("aria-label"),
    ),
  ).toEqual(["参数", "错误"]);
  expect(card().textContent).toContain("user rejected MCP tool call");
  expect(card().querySelector(".command-activity-transcript")).toBe(document.activeElement);
});
