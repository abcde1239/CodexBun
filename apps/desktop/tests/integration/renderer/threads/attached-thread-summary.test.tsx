// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ProjectWorkbench } from "@renderer/features/home/components/ProjectWorkbench";
import { listAttachedThreads } from "@renderer/services/conversations/sidechat";
import { getGitWorktreeStatus } from "@renderer/services/projectTools/gitWorktree";
import {
  agentTask,
  changed,
  readAgentSettings,
} from "@renderer/services/conversations/externalAgents";
import { getChildTasks } from "@renderer/services/conversations/childThreadStatus";
import type { AgentProfile, AgentRow } from "@shared/conversation/externalAgents";
import type { ChatState } from "@renderer/features/threads/state/chatState";

vi.mock("@renderer/services/conversations/externalAgents", () => ({
  agentTask: vi.fn(),
  readAgentSettings: vi.fn(),
  changed: "external-agent-change",
  configured: "external-agent-settings",
}));
vi.mock("@renderer/services/conversations/childThreadStatus", () => ({
  getChildTasks: vi.fn(),
  stopChildTask: vi.fn(),
}));

vi.mock("@renderer/services/conversations/sidechat", () => ({ listAttachedThreads: vi.fn() }));
vi.mock("@renderer/services/projectTools/gitWorktree", () => ({
  getGitWorktreeStatus: vi.fn(),
  getGitWorktreeDiff: vi.fn(),
}));
vi.mock("@renderer/features/sidechat/components/SideChatPanel", () => ({
  forgetSideChat: vi.fn(),
  SideChatPanel: ({
    conversationId,
    parentThreadId,
    attachedThreadId,
    onThreadBound,
    onProjectNavigationLock,
  }: {
    conversationId: string;
    parentThreadId?: string;
    attachedThreadId?: string;
    onThreadBound?: (id: string | undefined) => void;
    onProjectNavigationLock?: (reason: string, busy?: boolean) => void;
  }) => (
    <>
      <button
        data-session={conversationId}
        data-parent={parentThreadId}
        data-attached={attachedThreadId}
        onClick={() => onThreadBound?.("attached-a")}
      >
        Bind conversation
      </button>
      <button data-reset onClick={() => onThreadBound?.(undefined)}>
        Reset conversation
      </button>
      <button data-start onClick={() => onProjectNavigationLock?.("Running", true)}>
        Start turn
      </button>
      <button data-finish onClick={() => onProjectNavigationLock?.("Draft", false)}>
        Finish turn
      </button>
    </>
  ),
}));

const namedThread = { id: "attached-a", title: "Review the plan" };
const list = vi.mocked(listAttachedThreads);
let el: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  list.mockReset().mockResolvedValue([]);
  vi.mocked(readAgentSettings).mockReset().mockResolvedValue({ enabled: false, profiles: [] });
  vi.mocked(agentTask).mockReset().mockResolvedValue({ rows: [] });
  vi.mocked(getChildTasks).mockReset().mockResolvedValue({ live: false, tasks: [] });
  vi.mocked(getGitWorktreeStatus).mockResolvedValue({
    isRepository: false,
    branch: null,
    truncated: false,
    entries: [],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
});

afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});

const render = async (
  threadId = "parent-a",
  workspacePath = "project-a",
  turns: ChatState["turns"] = [],
) => {
  await act(async () =>
    root.render(
      <ProjectWorkbench
        workspace={{ name: workspacePath, path: workspacePath }}
        threadActions={null}
        notice={null}
        navigationLock=""
        projectSelectionPending={false}
        onProjectNavigationLock={vi.fn()}
        busy={false}
        selectionVersion={0}
        activeThreadId={threadId}
        onActivate={vi.fn()}
      >
        {(summary, _openFile, actions) => (
          <>
            <button onClick={actions?.find(({ id }) => id === "side")?.onSelect}>/side</button>
            {summary?.(turns)}
          </>
        )}
      </ProjectWorkbench>,
    ),
  );
  const toggle = button(".thread-summary-trigger");
  if (toggle.getAttribute("aria-expanded") === "false") await click(toggle);
};
const group = () =>
  Array.from(el.querySelectorAll(".thread-summary section")).find(
    (section) => section.querySelector("h2")?.textContent === "侧边聊天",
  );
const row = (title: string) =>
  Array.from(group()?.querySelectorAll<HTMLButtonElement>(".thread-summary-repo") ?? []).find(
    (button) => button.textContent === title,
  );
const tabs = () =>
  Array.from(el.querySelectorAll<HTMLButtonElement>('[role="tab"][data-tool="sidechat"]'));
const panels = () => Array.from(el.querySelectorAll<HTMLButtonElement>("[data-session]"));
const refresh = () =>
  act(async () => {
    window.dispatchEvent(new Event("codexbun:attached-threads-changed"));
  });
const click = (button: HTMLButtonElement) => act(async () => button.click());
const button = (selector: string) => el.querySelector<HTMLButtonElement>(selector)!;
const deleteTab = (tab: HTMLButtonElement) =>
  act(async () => {
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  });

function deferredRows() {
  return Promise.withResolvers<Array<{ id: string; title: string }>>();
}

test("the summary hides an empty group and refreshes into named chat rows", async () => {
  await render();
  expect(list).toHaveBeenCalledWith({ workspacePath: "project-a", parentThreadId: "parent-a" });
  expect(group()).toBeUndefined();

  list.mockResolvedValue([namedThread, { id: "attached-b", title: "Try a second approach" }]);
  await refresh();
  expect(row(namedThread.title)?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(row("Try a second approach")).toBeDefined();
  await click(row(namedThread.title)!);
  expect(tabs().map((tab) => tab.textContent)).toEqual([namedThread.title]);
  expect(panels()[0]?.dataset).toMatchObject({ parent: "parent-a", attached: namedThread.id });

  list.mockResolvedValue([]);
  await refresh();
  expect(group()).toBeUndefined();
});

test("late results cannot cross a parent or workspace switch or replace a newer refresh", async () => {
  const oldParent = deferredRows();
  const oldWorkspace = deferredRows();
  const oldRefresh = deferredRows();
  list
    .mockReturnValueOnce(oldParent.promise)
    .mockReturnValueOnce(oldWorkspace.promise)
    .mockResolvedValueOnce([namedThread])
    .mockReturnValueOnce(oldRefresh.promise)
    .mockResolvedValueOnce([{ ...namedThread, title: "Renamed chat" }]);

  await render();
  await render("parent-b");
  await render("parent-b", "project-b");
  await refresh();
  await refresh();
  await act(async () => {
    oldParent.resolve([{ id: "old-parent", title: "Old parent" }]);
    oldWorkspace.resolve([{ id: "old-workspace", title: "Old workspace" }]);
    oldRefresh.resolve([namedThread]);
  });

  expect(list.mock.calls.map(([route]) => route)).toEqual([
    { workspacePath: "project-a", parentThreadId: "parent-a" },
    { workspacePath: "project-a", parentThreadId: "parent-b" },
    { workspacePath: "project-b", parentThreadId: "parent-b" },
    { workspacePath: "project-b", parentThreadId: "parent-b" },
    { workspacePath: "project-b", parentThreadId: "parent-b" },
  ]);
  expect(row("Renamed chat")).toBeDefined();
  for (const title of [namedThread.title, "Old parent", "Old workspace"]) {
    expect(row(title)).toBeUndefined();
  }
});

test("a bound tab keeps its creation parent, is focused by id, and can be reopened after close", async () => {
  await render();
  await click(
    Array.from(el.querySelectorAll("button")).find((node) => node.textContent === "/side")!,
  );
  const originalPanel = panels()[0]!;
  const originalTab = tabs()[0]!;
  await render("parent-b");
  expect(originalPanel.dataset.parent).toBe("parent-a");
  await click(originalPanel);
  expect(originalPanel.dataset.attached).toBeUndefined();

  list.mockImplementation(async ({ parentThreadId }) =>
    parentThreadId === "parent-a" ? [namedThread] : [],
  );
  await render();
  expect(button('[aria-label="主对话摘要"]').getAttribute("aria-expanded")).toBe("true");
  await click(row(namedThread.title)!);
  expect(tabs()).toEqual([originalTab]);
  expect(document.activeElement).toBe(originalTab);
  expect(originalTab.textContent).toBe(namedThread.title);

  await deleteTab(originalTab);
  expect(tabs()).toEqual([]);
  expect(row(namedThread.title)).toBeDefined();
  await click(row(namedThread.title)!);
  expect(panels()[0]!.dataset.session).not.toBe(originalPanel.dataset.session);
  expect(panels()[0]!.dataset).toMatchObject({ parent: "parent-a", attached: namedThread.id });
});

test("a running attached chat blocks mouse and keyboard close but can be hidden", async () => {
  list.mockResolvedValue([namedThread]);
  await render();
  await click(row(namedThread.title)!);
  const tab = tabs()[0]!;
  const close = button(".tools-tab-close");
  const tool = panels()[0]!.closest('[role="tabpanel"]')!;
  await click(button("[data-start]"));

  expect(close.disabled).toBe(true);
  await click(close);
  await deleteTab(tab);
  expect(tabs()).toEqual([tab]);
  await click(button('[aria-label="关闭右侧栏"]'));
  expect(tool.isConnected).toBe(true);
  expect(tool.hasAttribute("inert")).toBe(true);
  await click(button('[aria-label="显示标签页"]'));
  expect(tool.hasAttribute("inert")).toBe(false);
  expect(close.disabled).toBe(true);

  await click(button("[data-finish]"));
  expect(close.disabled).toBe(false);
  await deleteTab(tab);
  expect(tool.isConnected).toBe(false);
});

test("reset clears an attached tab's lookup and hydration ids without closing it", async () => {
  list.mockResolvedValue([namedThread]);
  await render();
  await click(row(namedThread.title)!);
  const original = panels()[0]!;
  await click(button("[data-reset]"));
  expect(panels()).toEqual([original]);
  expect(original.dataset.parent).toBe("parent-a");
  expect(original.dataset.attached).toBeUndefined();

  expect(button('[aria-label="主对话摘要"]').getAttribute("aria-expanded")).toBe("true");
  await click(row(namedThread.title)!);
  expect(tabs()).toHaveLength(2);
  expect(panels()[1]?.dataset.attached).toBe(namedThread.id);
});

const a2aScope = { workspacePath: "project-a", parentThreadId: "parent-a" };
const peer: AgentProfile = {
  id: "peer",
  name: "Peer agent",
  address: "https://agents.example.org/",
  protocol: "1.0",
  streaming: true,
};
const peerTask: AgentRow = {
  delegationId: "task-a",
  profileId: peer.id,
  name: peer.name,
  task: "First question",
  preview: "Partial answer",
  state: "running",
  canCheck: true,
  canContinue: false,
  cancelRequested: false,
};
const externalPanel = () => el.querySelector<HTMLElement>("[data-main-external] .a2a-task-panel")!;
const externalRows = () =>
  Array.from(
    el.querySelectorAll<HTMLButtonElement>(".thread-summary-child-group .thread-summary-child"),
  ).filter((button) => button.textContent?.includes("A2A"));
const clickByText = async (container: ParentNode, text: string) =>
  click(Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text)!);

test("model delegation refreshes only the owning parent summary and its open task", async () => {
  vi.mocked(readAgentSettings).mockResolvedValue({ enabled: true, profiles: [peer] });
  const task = vi.mocked(agentTask);
  await render();
  const trigger = button(".thread-summary-trigger");
  if (trigger.getAttribute("aria-expanded") === "false") await click(trigger);
  const notify = async (parentThreadId: string) => {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(changed, { detail: { ...a2aScope, parentThreadId } }));
    });
  };
  task.mockClear().mockResolvedValue({ rows: [peerTask] });
  await notify("other-parent");
  expect(task).not.toHaveBeenCalled();
  await notify(a2aScope.parentThreadId);
  const group = button(".thread-summary-agent-overview");
  if (group.getAttribute("aria-expanded") === "false") await click(group);
  expect(externalRows()).toHaveLength(1);
  await click(externalRows()[0]);
  task.mockResolvedValue({
    rows: [{ ...peerTask, state: "unknown", recovered: true, unverified: true, canCheck: true }],
  });
  await notify(a2aScope.parentThreadId);
  expect(
    Array.from(externalPanel().querySelectorAll(".project-bar button"), (b) => b.textContent),
  ).toEqual(["返回父会话", "移除记录", "核对"]);
  expect(externalPanel().textContent).toContain("上次会话的任务");
  expect(externalPanel().textContent).not.toMatch(/First question|Partial answer/);
  task.mockResolvedValue({
    rows: [
      {
        ...peerTask,
        state: "completed",
        recovered: true,
        historical: true,
        savedExcerpt: true,
        task: "Saved prompt",
        result: { text: "Saved reply", truncated: false },
      },
    ],
  });
  await notify(a2aScope.parentThreadId);
  expect(externalPanel().textContent).toContain("这是保存在本机的摘录，不代表远端当前状态。");
  expect(externalPanel().textContent).toContain("Saved prompt");
  expect(externalPanel().textContent).toContain("Saved reply");
  expect(externalPanel().querySelector(".a2a-task-composer")).toBeNull();
  expect(
    Array.from(externalPanel().querySelectorAll(".project-bar button"), (b) => b.textContent),
  ).toEqual(["返回父会话", "移除记录", "核对"]);
  task.mockResolvedValue({
    rows: [
      {
        ...peerTask,
        state: "completed",
        savedExcerpt: true,
        task: "Saved prompt",
        result: { text: "Verified reply", truncated: false },
      },
    ],
  });
  await notify(a2aScope.parentThreadId);
  expect(externalPanel().textContent).toContain("Verified reply");
  expect(externalPanel().textContent).toContain("Saved prompt");
  expect(externalPanel().textContent).toContain("此任务内容为保存在本机的摘录。");
  expect(externalPanel().textContent).not.toContain("上次记录：");
  expect(panels()).toHaveLength(0);
});

test("one counted group opens scoped A2A tasks in main, returns to the parent, and unmounts on navigation", async () => {
  const nativeId = "019a0000-0000-7000-8000-000000000002";
  const second: AgentRow = {
    ...peerTask,
    delegationId: "task-b",
    task: "Second question",
    state: "completed",
    result: { text: "Second answer", truncated: true },
  };
  const listTasks = vi.mocked(agentTask).mockImplementation(async (req) => ({
    rows:
      req.parentThreadId === a2aScope.parentThreadId && req.workspacePath === a2aScope.workspacePath
        ? [peerTask, second]
        : [],
  }));
  vi.mocked(readAgentSettings).mockResolvedValue({ enabled: true, profiles: [peer] });
  vi.mocked(getChildTasks).mockResolvedValue({
    live: true,
    tasks: [
      { id: nativeId, name: "Native reviewer", state: "running", activeTurnId: "child-turn" },
    ],
  });
  const turns: ChatState["turns"] = [
    {
      threadId: a2aScope.parentThreadId,
      turnId: "turn-a",
      requestId: "request-a",
      childThreadIds: [nativeId],
      status: "completed",
      prompt: "Delegate",
      approvals: [],
      closedApprovalKeys: [],
      items: [],
    },
  ];
  await render(a2aScope.parentThreadId, a2aScope.workspacePath, turns);
  const trigger = button(".thread-summary-trigger");
  if (trigger.getAttribute("aria-expanded") === "false") await click(trigger);
  const overview = button(".thread-summary-agent-overview");
  expect(overview.textContent).toContain("子智能体 · 3");
  expect(overview.getAttribute("aria-expanded")).toBe("false");
  expect(externalRows()).toHaveLength(0);
  await click(overview);
  expect(el.querySelector(".thread-summary-child-group")?.textContent).toContain("Native reviewer");
  expect(el.querySelector(".thread-summary-child-group")?.textContent).toContain("停止本轮");
  expect(externalRows()).toHaveLength(2);

  const detail = Promise.withResolvers<{ rows: AgentRow[] }>();
  // Summary visibility changes may also refresh the list while the detail mounts.
  const transcript = document.createElement("div");
  transcript.className = "chat-transcript";
  Object.defineProperties(transcript, {
    scrollHeight: { value: 1400 },
    clientHeight: { value: 500 },
  });
  el.querySelector("#main-chat-pane")!.append(transcript);
  transcript.scrollTop = 320;
  listTasks.mockReturnValue(detail.promise);
  await click(externalRows()[0]);
  expect(tabs()).toHaveLength(0);
  expect(document.activeElement).toBe(el.querySelector("[data-main-external]"));
  expect(externalPanel().querySelector('.loading-skeleton[data-scene="chat"]')).not.toBeNull();
  expect(externalPanel().textContent).not.toContain("正在读取 A2A 任务");
  await act(async () => detail.resolve({ rows: [peerTask, second] }));
  expect(externalPanel().textContent).toContain("First question");
  expect(externalPanel().textContent).not.toContain("Second answer");
  expect(panels()).toHaveLength(0);

  async function reopenTask(index: number) {
    const toggle = button(".thread-summary-trigger");
    if (toggle.getAttribute("aria-expanded") === "false") await click(toggle);
    const group = button(".thread-summary-agent-overview");
    if (group.getAttribute("aria-expanded") === "false") await click(group);
    await click(externalRows()[index]);
  }
  transcript.scrollTop = 0;
  const returnToParent = () => clickByText(externalPanel(), "返回父会话");
  await returnToParent();
  expect(externalPanel()).toBeNull();
  expect(transcript.scrollTop).toBe(320);
  expect(el.querySelector(".thread-summary-trigger")).not.toBeNull();
  await reopenTask(1);
  expect(tabs()).toHaveLength(0);
  const partialNotice = "仅显示部分结果，开头或结尾可能缺失。";
  expect(externalPanel().querySelector(".a2a-task-output")?.textContent).toBe("Second answer");
  expect(externalPanel().textContent).toContain(partialNotice);
  await returnToParent();
  await reopenTask(0);
  expect(tabs()).toHaveLength(0);
  expect(externalPanel().textContent).toContain("Partial answer");
  expect(externalPanel().textContent).not.toContain(partialNotice);
  expect(listTasks.mock.calls.every(([req]) => req.action === "list")).toBe(true);

  await returnToParent();
  await clickByText(el, "/side");
  expect(tabs()).toHaveLength(1);
  expect(panels()[0]?.dataset.parent).toBe(a2aScope.parentThreadId);
  expect(panels()[0]?.dataset.attached).toBeUndefined();
  await reopenTask(0);
  expect(externalPanel()).not.toBeNull();
  await render("parent-b");
  expect(externalPanel()).toBeNull();
  await render("parent-b", "project-b");
  expect(externalPanel()).toBeNull();
});

test("A2A details keep scoped check, stop, continue, and forget actions with their existing guards", async () => {
  let rows = [{ ...peerTask, state: "waiting-input" as const, canContinue: true }] as AgentRow[];
  vi.mocked(readAgentSettings).mockResolvedValue({ enabled: true, profiles: [peer] });
  const task = vi.mocked(agentTask).mockImplementation(async (request) => {
    if (request.action === "get") {
      rows = [{ ...peerTask, state: "waiting-auth", canContinue: true }];
    }
    if (request.action === "cancel") {
      rows = [{ ...peerTask, state: "unknown", cancelRequested: true, recovered: true }];
    }
    if (request.action === "forget") rows = [];
    if (request.action !== "list") window.dispatchEvent(new Event(changed));
    return { rows };
  });
  await render();
  const trigger = button(".thread-summary-trigger");
  if (trigger.getAttribute("aria-expanded") === "false") await click(trigger);
  await click(button(".thread-summary-agent-overview"));
  await click(externalRows()[0]);
  expect(task.mock.calls.every(([req]) => req.action === "list")).toBe(true);
  const field = externalPanel().querySelector<HTMLTextAreaElement>(".a2a-task-composer textarea")!;
  expect(
    externalPanel().querySelector(".chat > .chat-transcript > .chat-column > .chat-turn"),
  ).not.toBeNull();
  expect(
    field.closest(".chat > .chat-composer.composer .composer-input-area .composer-text-field"),
  ).not.toBeNull();
  expect(externalPanel().querySelector(".project-bar details")?.hasAttribute("open")).toBe(false);
  expect(externalPanel().querySelector(".chat > .a2a-task-actions, .a2a-task-heading")).toBeNull();
  expect(externalPanel().querySelector(".chat-turn > .chat-user-prompt")).not.toBeNull();
  const menu = externalPanel().querySelector("details")!;
  await act(async () => menu.querySelector("summary")!.click());
  expect(menu.open).toBe(true);
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(menu.open).toBe(false);
  expect(field.getAttribute("aria-label")).toBe("补充输入");
  expect(field.value).toBe("");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      "Follow-up",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  task.mockResolvedValueOnce({ rows, ticket: "test-ticket" });
  const enter = (options: KeyboardEventInit = {}) =>
    act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }),
      );
    });
  const before = task.mock.calls.length;
  await enter({ isComposing: true });
  await enter({ shiftKey: true });
  expect(task).toHaveBeenCalledTimes(before);
  await enter();
  await enter({ repeat: true });
  await enter();
  expect(task).toHaveBeenCalledTimes(before + 1);
  expect(task).toHaveBeenLastCalledWith({
    ...a2aScope,
    action: "prepare",
    previousId: peerTask.delegationId,
    profileId: peer.id,
    text: "Follow-up",
  });
  expect(field.readOnly).toBe(true);
  expect(externalPanel().querySelector(".a2a-task-composer")?.textContent).toContain(peer.address);
  await clickByText(externalPanel(), "确认发送");
  expect(task).toHaveBeenCalledWith({ ...a2aScope, action: "confirm", ticket: "test-ticket" });
  expect(externalPanel().querySelector("dialog")).toBeNull();

  await clickByText(externalPanel(), "核对");
  expect(externalPanel().textContent).toContain("请在外部服务完成认证后核对状态");
  expect(externalPanel().textContent).not.toMatch(/补充输入|继续/);
  await clickByText(externalPanel(), "停止");
  expect(externalPanel().textContent).toContain("停止待核实");
  expect(externalPanel().textContent).toContain("上次会话的任务");
  expect(externalPanel().textContent).not.toContain("First question");
  expect(
    Array.from(externalPanel().querySelectorAll(".project-bar button"), (b) => b.textContent),
  ).toEqual(["返回父会话", "移除记录", "核对"]);
  await clickByText(externalPanel(), "移除记录");
  expect(externalPanel().textContent).toContain("已无该 A2A 任务记录");
  expect(externalRows()).toHaveLength(0);
  for (const action of ["get", "cancel", "forget"]) {
    expect(task).toHaveBeenCalledWith({ ...a2aScope, action, id: peerTask.delegationId });
  }
});
