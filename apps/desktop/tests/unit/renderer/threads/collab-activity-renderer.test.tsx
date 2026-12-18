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
  CollabActivityEvent,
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
const started: CollabActivityEvent = {
  ...route,
  type: "collabActivity",
  stage: "started",
  itemId: "wait-1",
  tool: "wait",
  status: "inProgress",
};
const failure = { ...started, stage: "completed", status: "failed" } as const;
const unknown = { ...started, stage: "completed", status: "unknown" } as const;

let container: HTMLDivElement;
let root: Root;
const rows = (scope: ParentNode = container) => [
  ...scope.querySelectorAll<HTMLDetailsElement>("details.collab-activity"),
];
const state = (row: Element) => row.getAttribute("data-status");

async function expectSettledDisclosure(
  card: HTMLDetailsElement,
  title: string,
  status: Exclude<CollabActivityEvent["status"], "inProgress">,
  label: string,
) {
  const summary = card.querySelector("summary")!;
  expect(card.open).toBe(false);
  expect(summary.textContent).toBe(title);
  expect(state(card)).toBe(status);
  await act(async () => summary.click());
  expect(card.open).toBe(true);
  expect(card.querySelector(".command-activity-detail p")?.textContent).toBe(`协作状态：${label}`);
  await act(async () => summary.click());
  expect(card.open).toBe(false);
  expect(summary.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
}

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

async function openLiveTurn() {
  await openHistory([]);
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
  const form = container.querySelector("form")!;
  const editor = form.querySelector("textarea")!;
  await act(async () => {
    editTextarea(editor, "并行检查文件。");
    form.requestSubmit();
  });
  const { requestId } = vi.mocked(submitMessage).mock.lastCall![0];
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  const emit = (event: DesktopConversationEvent["event"]) =>
    act(async () => receive({ workspacePath, requestId, event }));
  await emit({ ...route, type: "turn" });
  return emit;
}

test("updates a live wait in place, ignores other routes and cannot downgrade its explicit failure", async () => {
  const emit = await openLiveTurn();
  await emit({ ...started, turnId: "other" });
  await emit({ ...started, threadId: "other" });
  expect(rows()).toHaveLength(0);
  await emit(started);
  const [row] = rows();
  expect(state(row)).toBe("inProgress");
  expect(row.open).toBe(false);
  expect(row.querySelector("summary")?.textContent).toBe("等待子智能体 · 进行中");
  await emit({ ...route, type: "message", itemId: "reply", text: "中间答复" });
  await emit(unknown);
  expect(state(row)).toBe("unknown");
  await emit(failure);
  await emit(failure);
  await emit(started);
  await emit(unknown);
  expect(rows()).toEqual([row]);
  await expectSettledDisclosure(row, "等待子智能体", "failed", "失败");
  expect(row.parentElement?.nextElementSibling?.textContent).toBe("中间答复");
});

test.each([
  { type: "completed", ...route },
  { type: "interrupted", ...route },
  { type: "error", message: "连接已断开" },
] as const)("does not claim live waiting after the parent settles with $type", async (end) => {
  const emit = await openLiveTurn();
  await emit(started);
  const [row] = rows();
  expect(state(row)).toBe("inProgress");
  expect(row.querySelector("summary")?.textContent).toBe("等待子智能体 · 进行中");
  await emit(end);
  expect(rows()).toEqual([row]);
  await expectSettledDisclosure(row, "等待子智能体", "unknown", "结果未知");
});

test("restores historical waits, failures and unknowns as passive rows outside collapsed tools", async () => {
  const command = {
    ...route,
    type: "commandCompleted",
    itemId: started.itemId,
    command: "Get-ChildItem",
    cwd: workspacePath,
    status: "completed",
    aggregatedOutput: "",
    exitCode: 0,
  } as const;
  const mcp = {
    ...route,
    type: "mcpToolCall",
    stage: "completed",
    itemId: "mcp",
    server: "docs",
    tool: "read",
    status: "completed",
  } as const;
  const failedSpawn = {
    ...failure,
    itemId: "spawn-failure",
    tool: "spawnAgent",
    receiverThreadIds: ["private-thread-id"],
    prompt: "private-collab-prompt",
    error: { message: "private-collab-error" },
  } as const;
  const secondRoute = { ...route, turnId: "second" };
  await openHistory([
    {
      ...route,
      status: "completed",
      prompt: "第一轮",
      events: [command, mcp, started, failedSpawn, unknown, { ...failure, ...secondRoute }],
    },
    {
      ...secondRoute,
      status: "interrupted",
      prompt: "第二轮",
      events: [
        { ...started, ...secondRoute },
        { ...started, ...secondRoute, itemId: "unclosed" },
        { ...started, ...secondRoute, stage: "completed", status: "interrupted" },
        { ...started, ...secondRoute, itemId: "finished", stage: "completed", status: "completed" },
      ],
    },
  ]);
  const [first, second] = container.querySelectorAll(".chat-turn");
  const group = first.querySelector<HTMLDetailsElement>("details[data-tool-activity-group]")!;
  expect(group.open).toBe(false);
  expect(group.parentElement?.nextElementSibling?.firstElementChild).toBe(rows(first)[0]);
  const groups = [
    {
      cards: rows(first),
      expected: [
        ["等待子智能体", "unknown", "结果未知"],
        ["创建子智能体", "failed", "失败"],
      ],
    },
    {
      cards: rows(second),
      expected: [
        ["等待子智能体", "interrupted", "已中断"],
        ["等待子智能体", "unknown", "结果未知"],
        ["等待子智能体", "completed", "已完成"],
      ],
    },
  ] as const;
  for (const { cards, expected } of groups) {
    expect(cards).toHaveLength(expected.length);
    for (const [index, [title, status, label]] of expected.entries()) {
      await expectSettledDisclosure(cards[index]!, title, status, label);
    }
  }
  expect(container.innerHTML).not.toMatch(/private-(thread|collab)/);
});
