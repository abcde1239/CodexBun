// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, useState, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import { getMainChatPermissionModes } from "@renderer/services/permissions/mainChatPermissions";
import { ProjectWorkbench } from "@renderer/features/home/components/ProjectWorkbench";
import { getChildTasks } from "@renderer/services/conversations/childThreadStatus";
import { CONTINUE_PROMPT, type RestoredTurn } from "@shared/conversation/conversation";

type ComposerProps = ComponentProps<
  typeof import("@renderer/features/composer/components/Composer").Composer
>;

vi.mock("@renderer/features/composer/components/Composer", () => ({
  Composer: ({
    disabled,
    draft,
    interrupted,
    onContinue,
    onEdit,
    onSend,
    permissions,
  }: ComposerProps) => (
    <>
      <textarea value={draft} onChange={(event) => onEdit(event.currentTarget.value)} />
      <output>{permissions?.mode}</output>
      {permissions?.availability.modes.includes("full-access") && (
        <button type="button" onClick={() => permissions.onChange("full-access")}>
          完全访问
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          expect(onSend).toBeTypeOf("function");
          void onSend!([]);
        }}
      >
        普通发送
      </button>
      {interrupted && onContinue && (
        <button type="button" disabled={disabled} onClick={() => onContinue()}>
          继续
        </button>
      )}
    </>
  ),
}));

vi.mock("@renderer/services/permissions/mainChatPermissions", () => ({
  getMainChatPermissionModes: vi.fn(),
}));

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
}));

vi.mock("@renderer/services/conversations/childThreadStatus", () => ({
  getChildTasks: vi.fn(),
  stopChildTask: vi.fn(),
}));
vi.mock("@renderer/services/projectTools/gitWorktree", async (load) => ({
  ...(await load<typeof import("@renderer/services/projectTools/gitWorktree")>()),
  getGitWorktreeStatus: vi.fn(async () => ({ isRepository: false })),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  ({ container, root } = createRendererRoot());
});
afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await removeRendererRoot(root, container);
  vi.unstubAllGlobals();
});

// The existing stream tests do not exercise duplicate continuation clicks or a rejection before a turn starts.
test("retries a rejected continuation in the same thread with a fresh request and preserves the draft", async () => {
  const workspacePath = "D:\\示例项目";
  vi.mocked(getMainChatPermissionModes).mockResolvedValue(["read-only", "full-access"]);
  const original = { threadId: "thread", turnId: "interrupted" };
  vi.mocked(getConversationHistory).mockResolvedValue([
    {
      ...original,
      prompt: "检查文件。",
      status: "interrupted",
      events: [{ ...original, type: "message", itemId: "reply", text: "已检查部分文件。" }],
    },
  ]);
  const submit = vi.mocked(submitMessage);
  submit
    .mockRejectedValueOnce(new Error("请求未被接受。"))
    .mockImplementation(async ({ requestId }) => ({ requestId }));
  await act(async () =>
    root.render(<Chat workspacePath={workspacePath} projectPickerDraft="未发送的草稿" />),
  );

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
  const continueButton = () => button("继续");
  await act(async () => button("完全访问")!.click());
  expect(container.querySelector("output")?.textContent).toBe("full-access");
  const turns = () => [...container.querySelectorAll(".chat-turn")];
  const alert = () => document.querySelector('.app-notification [role="alert"]')?.textContent;
  const firstButton = continueButton()!;
  await act(async () => {
    firstButton.click();
    firstButton.click();
  });
  expect(submit).toHaveBeenCalledTimes(1);
  const payload = {
    workspacePath,
    requestId: expect.any(String),
    expectedThreadId: original.threadId,
    continueFromTurnId: original.turnId,
    permissionMode: "read-only",
    text: CONTINUE_PROMPT,
  };
  expect(submit).toHaveBeenNthCalledWith(1, payload);
  // This recovery send uses read-only without changing the ordinary chat preference.
  expect(container.querySelector("output")?.textContent).toBe("full-access");
  expect(turns()).toHaveLength(1);
  expect(turns()[0].textContent).toContain("已检查部分文件。");
  expect(alert()).toBe("未能继续上次回复，可重试。请求未被接受。");
  expect(container.querySelector("textarea")?.value).toBe("未发送的草稿");

  await act(async () => continueButton()!.click());
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenNthCalledWith(2, payload);
  const [first, second] = submit.mock.calls.map(([message]) => message);
  expect(second.requestId).not.toBe(first.requestId);
  expect(turns()).toHaveLength(2);
  expect(turns()[0].textContent).toContain("你已停止");
  expect(continueButton()).toBeUndefined();
  expect(alert()).toBeUndefined();

  const editor = container.querySelector("textarea")!;
  await act(async () => {
    editTextarea(editor, "提交期间修改的草稿");
  });
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  await act(async () => {
    receive({
      workspacePath,
      requestId: second.requestId,
      event: { type: "turn", threadId: original.threadId, turnId: "continued" },
    });
    receive({
      workspacePath,
      requestId: second.requestId,
      event: {
        type: "connection",
        threadId: original.threadId,
        turnId: "continued",
        connection: { label: "正在重新连接 2/5", detail: "HTTP 502 · 上游连接握手失败。" },
      },
    });
  });
  const details = container.querySelector<HTMLDetailsElement>("details.turn-connection")!;
  expect(details.open).toBe(true);
  expect(details.textContent).toContain("HTTP 502 · 上游连接握手失败。");
  expect(details.querySelector("summary")?.textContent).toBe("正在重新连接 2/5");
  await act(async () => details.querySelector("summary")!.click());
  expect(details.open).toBe(false);
  await act(async () =>
    receive({
      workspacePath,
      requestId: second.requestId,
      event: { type: "delta", threadId: original.threadId, turnId: "continued", text: "恢复" },
    }),
  );
  expect(container.querySelector("details.turn-connection")).toBeNull();
  await act(async () => {
    receive({
      workspacePath,
      requestId: second.requestId,
      event: { type: "error", message: "回合已开始后出错。" },
    });
  });
  const history = container.querySelector<HTMLDetailsElement>("details.retry-history")!;
  expect(history.open).toBe(false);
  await act(async () => history.querySelector("summary")!.click());
  expect(history.textContent).toContain("HTTP 502");
  expect(turns()).toHaveLength(2);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("回合已开始后出错。");
  expect(continueButton()).toBeUndefined();
  expect(editor.value).toBe("提交期间修改的草稿");

  await act(async () => button("完全访问")!.click());
  await act(async () => button("普通发送")!.click());
  expect(submit).toHaveBeenNthCalledWith(3, {
    workspacePath,
    requestId: expect.any(String),
    expectedThreadId: original.threadId,
    permissionMode: "full-access",
    text: "提交期间修改的草稿",
  });
});

test("opens saved child history from the right summary, sends explicitly read-only and returns focus to the parent row", async () => {
  const workspace = { path: "D:/project", name: "Project" };
  const parent = "019a0000-0000-7000-8000-000000000001";
  const child = "019a0000-0000-7000-8000-000000000002";
  const parentTurn = { threadId: parent, turnId: "parent-turn" };
  const childTurn = { threadId: child, turnId: "child-turn" };
  const turns: Record<string, RestoredTurn[]> = {
    [parent]: [
      {
        ...parentTurn,
        prompt: "Original parent prompt",
        status: "completed",
        events: [{ ...parentTurn, type: "childThreadsCreated", childThreadIds: [child] }],
      },
    ],
    [child]: [
      {
        ...childTurn,
        prompt: "Original child task",
        status: "interrupted",
        events: [
          { ...childTurn, type: "message", itemId: "answer", text: "Persisted child reply" },
        ],
      },
    ],
  };
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  vi.mocked(getMainChatPermissionModes).mockResolvedValue(["full-access"]);
  vi.mocked(getChildTasks).mockResolvedValue({
    live: false,
    tasks: [{ id: child, name: "Child", state: "interrupted" }],
  });
  const submit = vi.mocked(submitMessage).mockClear().mockRejectedValueOnce(new Error("fixture"));
  let select: (id: string) => void;
  const activate = vi.fn(async (id: string | null) => {
    if (!id || !turns[id]) return false;
    select(id);
    return true;
  });
  function Workbench() {
    const [route, setRoute] = useState({ threadId: parent, version: 0 });
    select = (id) => setRoute(({ version }) => ({ threadId: id, version: version + 1 }));
    return (
      <ProjectWorkbench
        workspace={workspace}
        threadActions={null}
        notice={null}
        navigationLock=""
        projectSelectionPending={false}
        onProjectNavigationLock={() => {}}
        busy={false}
        selectionVersion={route.version}
        activeThreadId={route.threadId}
        onActivate={activate}
      >
        {(
          threadSummary,
          _file,
          _slash,
          _review,
          _summaryButton,
          _reviewSidebar,
          onReadChildRoute,
        ) => (
          <Chat
            key={route.threadId}
            workspacePath={workspace.path}
            route={{
              id: route.version,
              savedThreadId: route.threadId,
              foreground: true,
              onRetentionChange() {},
            }}
            registeredProject
            threadSummary={threadSummary}
            onReadChildRoute={onReadChildRoute}
            routeHistory={{
              threadId: route.threadId,
              turns: turns[route.threadId],
              revision: String(route.version),
              ...(route.threadId === child && {
                childRoute: { parentThreadId: parent, continuation: "read-only" },
              }),
            }}
          />
        )}
      </ProjectWorkbench>
    );
  }
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((entry) => entry.textContent === text);
  await act(async () => root.render(<Workbench />));
  const summary = container.querySelector<HTMLButtonElement>(".thread-summary-trigger")!;
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  await act(async () => summary.click());
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".thread-summary-agent-overview")!.click(),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".thread-summary-child")!.click(),
  );
  expect(activate).toHaveBeenNthCalledWith(1, child, { reportError: false });
  expect(container.textContent).toContain("Persisted child reply");
  expect(submit).not.toHaveBeenCalled();
  expect(button("继续")).toBeUndefined();
  await act(async () => button("完全访问")!.click());
  expect(container.querySelector("output")?.textContent).toBe("read-only");
  await act(async () =>
    editTextarea(container.querySelector("textarea")!, "Manual child follow-up"),
  );
  await act(async () => button("普通发送")!.click());
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      text: "Manual child follow-up",
      expectedThreadId: child,
      permissionMode: "read-only",
    }),
  );
  await act(async () => button("返回父会话")!.click());
  expect(activate).toHaveBeenNthCalledWith(2, parent, { reportError: true });
  expect(container.textContent).toContain("Original parent prompt");
  expect(container.textContent).not.toContain("Persisted child reply");
  expect(document.activeElement).toBe(container.querySelector(".thread-summary-child"));
  expect(button("返回父会话")).toBeUndefined();
});

test("a cold history-only child renders its durable history but no composer", async () => {
  const threadId = "019a0000-0000-7000-8000-000000000002";
  const childRoute = {
    parentThreadId: "019a0000-0000-7000-8000-000000000001",
    continuation: "history-only",
  } as const;
  vi.mocked(getMainChatPermissionModes).mockResolvedValue(["full-access"]);
  vi.mocked(getConversationHistory).mockImplementationOnce(
    async (_path, _model, thread, _mobile, child) => {
      thread?.(threadId);
      child?.(childRoute);
      return [
        {
          threadId,
          turnId: "saved",
          prompt: "Persisted V2 history",
          status: "completed",
          events: [],
        },
      ];
    },
  );
  const onReadChildRoute = vi.fn();
  const submit = vi.mocked(submitMessage).mockClear();
  await act(async () =>
    root.render(
      <Chat
        workspacePath="D:/project"
        registeredProject
        route={{ id: 1, savedThreadId: threadId, foreground: true, onRetentionChange() {} }}
        onReadChildRoute={onReadChildRoute}
      />,
    ),
  );
  expect(onReadChildRoute).toHaveBeenCalledWith(threadId, childRoute);
  expect(container.textContent).toContain("Persisted V2 history");
  expect(container.textContent).toContain("此子会话仅可查看历史");
  expect(container.querySelector("textarea")).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

test("restores interrupted plain text before first output without submitting a continuation", async () => {
  const workspacePath = "D:/project";
  vi.mocked(getMainChatPermissionModes).mockResolvedValue(["request-approval"]);
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  const submit = vi
    .mocked(submitMessage)
    .mockClear()
    .mockImplementation(async ({ requestId }) => ({ requestId }));
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  const editor = container.querySelector("textarea")!;
  const click = async (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === label)!.click(),
    );
  await act(async () => {
    editTextarea(editor, "test");
  });
  await click("普通发送");
  const requestId = submit.mock.lastCall![0].requestId;
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  await act(async () => {
    for (const type of ["turn", "interrupted"] as const)
      receive({ workspacePath, requestId, event: { type, threadId: "thread", turnId: "turn" } });
  });
  expect(editor.value).toBe("");
  await click("继续");
  expect(editor.value).toBe("test");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
  await click("普通发送");
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.lastCall![0].text).toBe("test");
  expect(submit.mock.lastCall![0].continueFromTurnId).toBeUndefined();
});
