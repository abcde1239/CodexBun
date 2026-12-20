// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ProjectWorkbench } from "@renderer/features/home/components/ProjectWorkbench";
import { listAttachedThreads } from "@renderer/services/conversations/sidechat";
import { getGitWorktreeStatus } from "@renderer/services/projectTools/gitWorktree";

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

const render = (threadId = "parent-a", workspacePath = "project-a") =>
  act(async () =>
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
            {summary?.([])}
          </>
        )}
      </ProjectWorkbench>,
    ),
  );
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
  await click(el.querySelector<HTMLButtonElement>('button[aria-label="主对话摘要"]')!);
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

  await click(button('button[aria-label="主对话摘要"]'));
  await click(row(namedThread.title)!);
  expect(tabs()).toHaveLength(2);
  expect(panels()[1]?.dataset.attached).toBe(namedThread.id);
});
