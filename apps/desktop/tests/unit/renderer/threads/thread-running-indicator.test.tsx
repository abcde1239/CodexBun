// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { SidebarPinned } from "@renderer/features/app/components/sidebar/SidebarPinned";
import { SidebarThreadActions } from "@renderer/features/app/components/menus/SidebarThreadActions";
import {
  pinKey,
  type SidebarPin,
  type SidebarPins,
} from "@renderer/features/app/hooks/useSidebarPins";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { Chat } from "@renderer/features/threads/components/Chat";
import { Home } from "@renderer/features/home/components/Home";
import { ThreadRunningProvider } from "@renderer/features/threads/components/navigation/ThreadRunningProvider";
import { useIsThreadRunning } from "@renderer/features/threads/hooks/useThreadRunning";
import {
  decideFileApproval,
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";
import type { Workspace } from "@shared/workspace/workspace";

vi.mock("@renderer/services/conversations/conversation", () => ({
  decideFileApproval: vi.fn(),
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
}));

// Route/approval tests run without a desktop transport or a real worktree.
vi.mock("@renderer/services/projectTools/gitWorktree", async (original) => ({
  ...(await original<object>()),
  getGitWorktreeStatus: async () => ({ isRepository: false }),
}));

vi.mock("@renderer/features/threads/components/approvals/ApprovalCard", () => ({
  ApprovalCard: ({ onDecide }: { onDecide: (decision: "accept") => Promise<void> }) => (
    <button type="button" onClick={() => void onDecide("accept")}>
      批准文件变更
    </button>
  ),
}));

const workspacePath = "D:\\示例项目";
const otherPath = "D:\\另一项目";
const threadId = "01960e2a-54cd-7f50-8e97-be31b6f469c9";
const selectedId = "01960e2a-54cd-7f50-8e97-be31b6f469ca";
const activeTurn = { threadId, turnId: "live-turn" };
const regularTitle = "主对话";
const pinnedTitle = "已置顶的主对话";
const ownerPin = { path: workspacePath, threadId, title: pinnedTitle } as SidebarPin;
const otherPin = { ...ownerPin, path: otherPath, title: "另一项目中的同 ID 会话" };
const pins = {
  pins: [ownerPin, otherPin],
  keys: new Set([pinKey(ownerPin), pinKey(otherPin)]),
  toggle: vi.fn(),
  saveError: false,
} as SidebarPins;
const projects = [
  { path: workspacePath, name: "示例项目" },
  { path: otherPath, name: "另一项目" },
] as Workspace[];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  vi.clearAllMocks();
  ({ container, root } = createRendererRoot());
  vi.mocked(getConversationHistory).mockResolvedValue([
    { threadId, turnId: "restored-turn", prompt: "已完成的请求", status: "completed", events: [] },
  ]);
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
});
afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await removeRendererRoot(root, container);
  vi.unstubAllGlobals();
});

function render(workspace = workspacePath) {
  return act(async () => {
    root.render(
      <ThreadRunningProvider>
        <div className="sidebar">
          <ul>
            {[
              { pin: ownerPin, id: threadId, title: regularTitle },
              {
                pin: { ...ownerPin, threadId: selectedId },
                id: selectedId,
                title: "已选中的其他会话",
              },
            ].map(({ pin, id, title }) => (
              <SidebarThreadActions
                key={id}
                workspacePath={workspacePath}
                threadId={id}
                title={title}
                locked
                canEdit
                pin={pin}
                pins={pins}
                onChanged={() => {}}
              >
                <button
                  type="button"
                  className="sidebar-item-link"
                  disabled
                  aria-current={id === selectedId ? "true" : undefined}
                >
                  {title}
                </button>
              </SidebarThreadActions>
            ))}
          </ul>
          <SidebarPinned
            pins={pins}
            projects={projects}
            workspace={undefined}
            navigation={null}
            locked
            onOpenProject={vi.fn()}
            fallbackFocus={vi.fn()}
          />
        </div>
        <Chat key={workspace} workspacePath={workspace} />
      </ThreadRunningProvider>,
    );
  });
}

async function send() {
  const form = container.querySelector("form")!;
  const editor = form.querySelector("textarea")!;
  await act(async () => {
    editTextarea(editor, "检查文件。");
    form.requestSubmit();
  });
  const { requestId } = vi.mocked(submitMessage).mock.lastCall![0];
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  return (event: DesktopConversationEvent["event"], path = workspacePath, id = requestId) =>
    act(async () => receive({ workspacePath: path, requestId: id, event }));
}

const indicators = () => [
  ...container.querySelectorAll(".sidebar-thread-menu-row > .sidebar-thread-running-indicator"),
];
const runningTitles = () =>
  indicators().map(
    (indicator) => indicator.parentElement?.querySelector(".sidebar-item-link")?.textContent,
  );

// Transcript coverage exercises terminal reconciliation, but does not mount either sidebar row.
test.each(["completed", "interrupted", "error"] as const)(
  "projects only the exact main-chat owner to both row copies and clears on %s",
  async (type) => {
    await render();
    expect(runningTitles()).toEqual([]);
    const emit = await send();
    expect(runningTitles()).toEqual([]);
    const started = { ...activeTurn, type: "turn" } as const;
    await emit(started, otherPath);
    await emit(started, workspacePath, "other-request");
    expect(runningTitles()).toEqual([]);

    await emit(started);
    expect(runningTitles()).toEqual([regularTitle, pinnedTitle]);
    for (const indicator of indicators()) {
      expect(indicator.matches('span[role="img"][aria-label="会话运行中"]:not([tabindex])')).toBe(
        true,
      );
    }

    const terminal: DesktopConversationEvent["event"] =
      type === "error" ? { type, message: "请求失败" } : { ...activeTurn, type };
    await emit(terminal, otherPath);
    await emit(terminal, workspacePath, "other-request");
    expect(runningTitles()).toEqual([regularTitle, pinnedTitle]);
    await emit(terminal);
    expect(runningTitles()).toEqual([]);
  },
);

test("releases the previous owner when the main chat route is replaced without a terminal event", async () => {
  await render();
  const emit = await send();
  await emit({ ...activeTurn, type: "turn" });
  expect(runningTitles()).toEqual([regularTitle, pinnedTitle]);
  await render(otherPath);
  expect(runningTitles()).toEqual([]);
});

function RunningProbe({ id, name }: { id: string; name: string }) {
  const running = useIsThreadRunning(workspacePath, id);
  return <span data-probe={name} data-running={running} />;
}

// Single-route tests cannot catch eviction on activation, a background approval going to the
// foreground owner, or one running lease clearing another. Exercise Home with two provider scopes.
test("keeps two bound routes live across selection and sends approvals to the original owner", async () => {
  const listeners = new Set<Parameters<typeof subscribeConversation>[0]>();
  vi.mocked(subscribeConversation).mockImplementation((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  const setNavigationLock = vi.fn();
  const refresh = vi.fn();
  const home: ComponentProps<typeof Home> = {
    desktop: true,
    workspace: projects[0]!,
    loading: false,
    selecting: false,
    error: "",
    choose: vi.fn(),
    chooseForNewChat: vi.fn(),
    busy: false,
    selectionVersion: 0,
    navigation: null,
    navigationError: "",
    setNavigationLock,
    navigationLock: "",
    projectNavigationLock: "",
    setProjectNavigationLock: vi.fn(),
    refresh,
    switching: false,
    projects,
    projectsLoaded: true,
    registeredProjectCount: projects.length,
    projectsError: "",
    refreshProjects: vi.fn(),
    onOpenProject: vi.fn(),
    activate: vi.fn(),
    onActivate: vi.fn(),
  };
  const select = (id: string, selectionVersion: number) =>
    act(async () => {
      const navigation = { activeThreadId: id, threads: [] } as NonNullable<typeof home.navigation>;
      root.render(
        <ThreadRunningProvider>
          <RunningProbe id={threadId} name="a" />
          <RunningProbe id={selectedId} name="b" />
          <ThreadRunningProvider>
            <RunningProbe id={threadId} name="isolated" />
          </ThreadRunningProvider>
          <Home {...home} navigation={navigation} selectionVersion={selectionVersion} />
        </ThreadRunningProvider>,
      );
    });
  const editor = () => container.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  const edit = (text: string) =>
    act(async () => {
      const field = editor();
      editTextarea(field, text);
    });
  const submit = async (text: string) => {
    await edit(text);
    await act(async () => editor().form!.requestSubmit());
    return vi.mocked(submitMessage).mock.lastCall![0];
  };
  const emit = (requestId: string, event: DesktopConversationEvent["event"]) =>
    act(async () => {
      for (const listener of listeners) listener({ workspacePath, requestId, event });
    });
  const running = (name: string) =>
    container.querySelector(`[data-probe="${name}"]`)?.getAttribute("data-running");

  try {
    await select(threadId, 0);
    const a = await submit("甲的请求");
    expect(a.expectedThreadId).toBe(threadId);
    expect(setNavigationLock.mock.lastCall?.[0]).not.toBe("");
    await emit(a.requestId, { ...activeTurn, type: "turn" });
    expect(setNavigationLock).toHaveBeenLastCalledWith("");
    await edit("甲的草稿");

    await select(selectedId, 1);
    expect(editor().value).toBe("");
    const b = await submit("乙的请求");
    expect(b.expectedThreadId).toBe(selectedId);
    const bTurn = { threadId: selectedId, turnId: "second-turn" };
    await emit(b.requestId, { ...bTurn, type: "turn" });
    expect([running("a"), running("b"), running("isolated")]).toEqual(["true", "true", "false"]);
    const approval = { ...activeTurn, approvalKey: "approval-a", itemId: "file-a" };
    await emit(a.requestId, {
      ...approval,
      type: "fileApprovalRequested",
    } as DesktopConversationEvent["event"]);
    expect(container.textContent).not.toContain("批准文件变更");
    expect(container.textContent).not.toContain("甲的请求");
    expect(container.querySelectorAll("#chat-heading")).toHaveLength(1);

    await select(threadId, 2);
    expect(getConversationHistory).toHaveBeenCalledTimes(2);
    expect(editor()).toBeNull();
    expect(container.textContent).toContain("甲的请求");
    expect(container.textContent).not.toContain("乙的请求");
    const approve = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "批准文件变更",
    );
    expect(approve).toBeDefined();
    await act(async () => approve!.click());
    expect(editor().value).toBe("甲的草稿");
    expect(decideFileApproval).toHaveBeenCalledWith({
      workspacePath,
      requestId: a.requestId,
      ...approval,
      decision: "accept",
    });
    await emit(b.requestId, { ...bTurn, type: "completed", durationMs: 2_000 });
    expect([running("a"), running("b")]).toEqual(["true", "false"]);
    expect(refresh).not.toHaveBeenCalled();

    await select(selectedId, 3);
    const restored = container.querySelector(".chat-turn:has(.chat-turn-duration)");
    expect(restored?.querySelector(".chat-prompt")?.textContent).toBe("乙的请求");
    expect(restored?.querySelector(".chat-turn-duration")?.textContent).toBe("用时 2秒");
    expect(restored?.querySelector(".chat-turn-actions")).toBeNull();
    expect(restored?.textContent).not.toContain("回复已完成");
    expect(editor().value).toBe("");
    expect(getConversationHistory).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    vi.mocked(subscribeConversation).mockImplementation(() => () => {});
  }
});

test("keeps the resting ring static unless motion is explicitly allowed", () => {
  // jsdom cannot run CSS animations; guard the stylesheet's opt-in contract.
  const indicatorCss = readFileSync(
    new NodeURL(
      "../../../../src/renderer/features/app/components/thread-running-indicator.css",
      import.meta.url,
    ),
    "utf8",
  );
  expect(indicatorCss).toMatch(/inline-size: 12px;\s*block-size: 12px;\s*border:/u);
  expect(indicatorCss.match(/\banimation\s*:/gu)).toHaveLength(1);
  expect(indicatorCss).toMatch(
    /:where\(:root\[data-motion="on"\]\)\s*\{\s*\.sidebar-thread-running-indicator::before\s*\{\s*animation:/u,
  );
});
