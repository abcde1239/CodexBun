// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import { ComposerSettings } from "@renderer/features/settings/components/composer/ComposerSettings";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation";
import { editTextarea } from "../../../support/editTextarea";

const { history, listeners, submitMessage, startDetachedReview } = vi.hoisted(() => ({
  history: vi.fn(),
  listeners: new Set<(message: DesktopConversationEvent) => void>(),
  submitMessage: vi.fn(),
  startDetachedReview: vi.fn(),
}));
function subscribeConversation(listener: (message: DesktopConversationEvent) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: history,
  submitMessage,
  subscribeConversation,
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  subscribeConversation,
  getDesktopRpc: async () => ({
    request: {
      startDetachedReview,
      getProjectReviewSettings: async ({ workspacePath }: { workspacePath: string }) => ({
        workspacePath,
        reviewEnabled: true,
        navigationEnabled: true,
      }),
    },
  }),
}));

const workspacePath = "project";
const originThreadId = "d66aae81-dddc-4897-8236-bdaad8d63234";
const reviewThreadId = "c6f0dee2-4a5a-4f39-9916-bc96e102dff7";
const turnId = "review-turn";
const requestId = "review-request";
const live: RestoredTurn = {
  threadId: reviewThreadId,
  turnId,
  liveReviewRequestId: requestId,
  prompt: "代码审查 · 未提交更改",
  status: "unknown",
  events: [],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const dialogMethods = ["showModal", "close"] as const;
const dialogPrototype = HTMLDialogElement.prototype;
const originalDialogMethods = dialogMethods.map((name) =>
  Object.getOwnPropertyDescriptor(dialogPrototype, name),
);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  localStorage.clear();
  for (const name of dialogMethods)
    Object.defineProperty(dialogPrototype, name, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = name === "showModal";
      },
    });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  dialogMethods.forEach((name, index) => {
    const original = originalDialogMethods[index];
    if (original) Object.defineProperty(dialogPrototype, name, original);
    else Reflect.deleteProperty(dialogPrototype, name);
  });
  vi.unstubAllGlobals();
});

function chat(threadId: string, openReview?: (id: string) => void) {
  return (
    <Chat
      key={threadId}
      workspacePath={workspacePath}
      registeredProject
      route={{ id: 1, foreground: true, savedThreadId: threadId, onRetentionChange() {} }}
      onOpenReviewThread={openReview}
    />
  );
}

function publish(snapshot: RestoredTurn, type: "turn" | "completed", path = workspacePath) {
  const notice = {
    workspacePath: path,
    requestId: snapshot.liveReviewRequestId!,
    detachedReview: snapshot,
    event: { type, threadId: snapshot.threadId, turnId: snapshot.turnId },
  };
  for (const listener of listeners) listener(notice);
}

function completed(text: string): RestoredTurn {
  return {
    ...live,
    status: "completed",
    events: [
      {
        type: "toolDetail",
        status: "completed",
        toolType: "review",
        threadId: reviewThreadId,
        turnId,
        itemId: "result",
        title: "代码审查结果",
        text,
      },
    ],
  };
}

test("the Input settings default is used by /review and the confirmed receipt opens the independent conversation", async () => {
  history.mockResolvedValue([]);
  const openReview = vi.fn();
  startDetachedReview.mockResolvedValue({
    workspacePath,
    originThreadId,
    reviewThreadId,
    turnId,
    requestId,
  });
  await act(async () =>
    root.render(
      <>
        <ComposerSettings />
        {chat(originThreadId, openReview)}
      </>,
    ),
  );
  const preference = [...container.querySelectorAll("select")].find((node) =>
    node.closest("label")?.textContent?.startsWith("默认审查位置"),
  )!;
  expect(preference.value).toBe("inline");
  act(() => {
    preference.value = "detached";
    preference.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(localStorage.getItem("codexBun.composer.reviewDelivery")).toBe("detached");
  const input = container.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  act(() => editTextarea(input, "/review"));
  act(() => input.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  const dialog = container.querySelector<HTMLDialogElement>(".review-launcher")!;
  expect(dialog.open).toBe(true);
  const start = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(start.textContent).toBe("开始独立审查");
  await act(async () => start.click());
  expect(startDetachedReview).toHaveBeenCalledExactlyOnceWith(
    {
      workspacePath,
      originThreadId,
      target: { type: "uncommittedChanges" },
    },
    { maxRequestTime: 65_000 },
  );
  expect(input.value).toBe("");
  expect(submitMessage).not.toHaveBeenCalled();
  await act(async () => publish(completed("独立审查发现的问题"), "completed"));
  expect(container.textContent).not.toContain("独立审查发现的问题");
  expect(container.querySelector(".chat-input-tools [role=status].chat-sr-only")?.textContent).toBe(
    "已启动独立审查。",
  );
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "打开审查会话")!
      .click(),
  );
  expect(openReview).toHaveBeenCalledExactlyOnceWith(reviewThreadId);
});

test("a terminal event arriving during history loading updates only its correlated review", async () => {
  const pending = Promise.withResolvers<RestoredTurn[]>();
  history.mockReturnValue(pending.promise);
  await act(async () => root.render(chat(reviewThreadId)));
  await act(async () => publish(completed("核对后的审查结果"), "completed"));
  await act(async () => pending.resolve([live]));
  expect(container.textContent).toContain("核对后的审查结果");
  expect(container.textContent).not.toContain("正在独立审查");
  await act(async () => publish({ ...completed("迟到的结果"), turnId: "foreign" }, "completed"));
  expect(container.textContent).not.toContain("迟到的结果");
});

test("a live review is read-only and ignores foreign workspace, thread, turn and request identities", async () => {
  history.mockResolvedValue([live]);
  await act(async () => root.render(chat(reviewThreadId)));
  const field = container.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  const send = field.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  act(() => editTextarea(field, "稍后发送的草稿"));
  expect(send.disabled).toBe(true);
  expect(container.textContent).toContain("正在独立审查");
  await act(async () => {
    const snapshot = completed("外部审查内容");
    publish(snapshot, "completed", "other-project");
    publish({ ...snapshot, threadId: originThreadId }, "completed");
    publish({ ...snapshot, turnId: "another" }, "completed");
    publish({ ...snapshot, liveReviewRequestId: "another" }, "completed");
  });
  expect(container.textContent).not.toContain("外部审查内容");
  expect(container.textContent).toContain("正在独立审查");
  await act(async () => publish(completed("已核验的审查结果"), "completed"));
  expect(container.textContent).toContain("已核验的审查结果");
  expect(field.value).toBe("稍后发送的草稿");
});
