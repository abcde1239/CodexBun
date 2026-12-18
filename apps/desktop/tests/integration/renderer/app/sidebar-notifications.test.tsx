// @vitest-environment jsdom
import { StrictMode, act, createRef, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopNotice } from "@shared/app/notifications";
import { Sidebar } from "@renderer/features/app/components/sidebar/Sidebar";
import { WindowShortcutHints } from "@renderer/features/app/utils/windowShortcutHints";
import { defaultWindowShortcutBindings } from "@renderer/features/app/utils/windowCommands";
import {
  ThreadRunningContext,
  createThreadRunningStore,
} from "@renderer/features/threads/state/threadRunningStore";
import { NotificationSettings } from "@renderer/features/settings/components/general/NotificationSettings";

const today = new Date(2026, 0, 15, 12);
const yesterday = new Date(2026, 0, 14, 12);
const directory = [
  { workspacePath: "/beta", id: "same", title: "发布计划", updatedAt: yesterday.getTime() / 1000 },
  { workspacePath: "local-chat:", id: "local", title: "草稿" },
];
vi.mock("@renderer/features/threads/hooks/useChatDirectory", () => ({
  useChatDirectory: () => directory,
}));
let snapshot: DesktopNotice[];
const listeners = new Set<() => void>();
vi.mock("@renderer/services/platform/desktopNotices", () => ({
  desktopNoticeSnapshot: () => snapshot,
  loadDesktopNotices: vi.fn(),
  subscribeDesktopNotices(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));
const projects = [
  { path: "/alpha", name: "Alpha" },
  { path: "/beta", name: "Beta" },
];
const navigation = { activeThreadId: "same", threads: [{ id: "same", title: "当前聊天" }] };
function notice(id: string, workspacePath: string, threadId: string): DesktopNotice {
  return { id, workspacePath, threadId, title: "回复已完成", createdAt: yesterday.getTime() };
}
const actions = {
  onOpenProject: vi.fn(),
  onOpenLocalThread: vi.fn(async () => true),
  onActivate: vi.fn(async () => true),
  onRevealMainChat: vi.fn(),
  onChoose: vi.fn(),
  onChooseForNewChat: vi.fn(async () => true),
  onRefresh: vi.fn(),
  onProjectsRefresh: vi.fn(),
};
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let store: ReturnType<typeof createThreadRunningStore>;
const trigger = createRef<HTMLButtonElement>();
function render(props: Partial<ComponentProps<typeof Sidebar>> = {}, key = 0) {
  return act(async () =>
    root.render(
      <StrictMode>
        <WindowShortcutHints.Provider
          value={{ bindings: defaultWindowShortcutBindings, activityButton: trigger }}
        >
          <ThreadRunningContext.Provider value={store}>
            <Sidebar
              key={key}
              desktop
              rail
              workspace={projects[0]}
              projects={projects}
              navigation={navigation}
              busy={false}
              loading={false}
              navigationError=""
              projectsError=""
              {...actions}
              {...props}
            />
            <NotificationSettings />
          </ThreadRunningContext.Provider>
        </WindowShortcutHints.Provider>
      </StrictMode>,
    ),
  );
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(today);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.clearAllMocks();
  snapshot = [
    notice("first", "/beta", "same"),
    notice("second", "/beta", "same"),
    notice("third", "local-chat:transient", "local"),
  ];
  store = createThreadRunningStore();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(listeners.size).toBe(0);
});
const click = (element: HTMLElement) => act(async () => element.click());
const bell = () => trigger.current!;
const list = () => container.querySelector<HTMLElement>(".sidebar-activity")!;
const row = (title: string) =>
  [...list().querySelectorAll<HTMLButtonElement>(".sidebar-activity-row")].find(
    (button) => button.textContent === title,
  )!;
const filter = () => list().querySelector<HTMLButtonElement>('[aria-label="仅显示未读活动"]')!;

test("the bell swaps the project list in place and Escape restores the trigger", async () => {
  await render();
  const projectsNav = container.querySelector<HTMLElement>('[aria-label="项目导航"]')!;
  expect(bell().dataset.hoverKey).toBe("Ctrl+Alt+U");
  expect(bell().getAttribute("aria-label")).toContain("2 个未读会话");
  await click(bell());
  expect(projectsNav.hidden).toBe(true);
  expect(bell().getAttribute("aria-controls")).toBe(list().id);
  expect(container.querySelector(".sidebar-compose")?.closest("[hidden]")).toBeNull();
  expect(container.querySelector('[aria-label="搜索项目和会话"]')).toBeTruthy();
  expect(row("当前聊天").getAttribute("aria-current")).toBe("true");
  expect(list().querySelectorAll('[aria-label="未读"]')).toHaveLength(2);
  await act(async () => {
    filter().focus();
    filter().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(bell());
  expect(projectsNav.hidden).toBe(false);
  await click(bell());
  await click(bell());
  expect(bell().getAttribute("aria-expanded")).toBe("false");
});

test("activity routes across projects and local sessions, persists reads per thread and handles new notices", async () => {
  await render({ projectLocked: true });
  await click(bell());
  expect(row("发布计划").disabled).toBe(true);
  await click(row("发布计划"));
  expect(actions.onOpenProject).not.toHaveBeenCalled();
  await render();
  await click(row("发布计划"));
  expect(actions.onOpenProject).toHaveBeenCalledExactlyOnceWith("/beta", "same");
  expect(row("发布计划").closest("section")?.getAttribute("aria-label")).toBe("昨天");
  expect(bell().getAttribute("aria-label")).toContain("1 个未读会话");
  await click(filter());
  expect(row("发布计划")).toBeUndefined();
  await click(row("草稿"));
  expect(actions.onOpenLocalThread).toHaveBeenCalledExactlyOnceWith("local");
  expect(list().querySelectorAll(".sidebar-activity-row")).toHaveLength(0);
  await render({}, 1);
  expect(bell().getAttribute("aria-label")).toBe("查看活动");
  await act(async () => {
    snapshot = [notice("new", "/beta", "same"), ...snapshot];
    for (const listener of listeners) listener();
  });
  await click(bell());
  expect(row("发布计划").querySelector('[aria-label="未读"]')).toBeTruthy();
  expect(row("草稿").querySelector('[aria-label="未读"]')).toBeNull();
});

test("the badge setting affects the bell while live running and unread indicators follow each thread", async () => {
  await render();
  const badgeSwitch = container.querySelector<HTMLInputElement>('[role="switch"]')!;
  await click(badgeSwitch);
  expect(bell().querySelector(".sidebar-notifications-dot")).toBeNull();
  await click(bell());
  expect(row("草稿").querySelector('[aria-label="未读"]')).toBeTruthy();
  let release!: () => void;
  let releaseSecond!: () => void;
  await act(async () => {
    release = store.getState().publish("/alpha", "same");
    releaseSecond = store.getState().publish("/alpha", "same");
  });
  expect(row("当前聊天").closest("section")?.getAttribute("aria-label")).toBe("优先事项");
  expect(row("当前聊天").querySelector('[aria-label="会话运行中"]')).toBeTruthy();
  await act(async () => release());
  expect(row("当前聊天").querySelector('[aria-label="会话运行中"]')).toBeTruthy();
  await act(async () => releaseSecond());
  expect(row("当前聊天").querySelector('[aria-label="会话运行中"]')).toBeNull();
  await click(badgeSwitch);
  expect(bell().querySelector(".sidebar-notifications-dot")).toBeTruthy();
});
