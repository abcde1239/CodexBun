// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, type ComponentProps } from "react";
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
import { CONTINUE_PROMPT } from "@shared/conversation/conversation";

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
  const alert = () => container.querySelector('[role="alert"]')?.textContent;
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
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("正在重新连接 2/5");
  await act(async () => details.querySelector("summary")!.click());
  expect(details.open).toBe(true);
  expect(details.textContent).toContain("HTTP 502");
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
  expect(turns()).toHaveLength(2);
  expect(alert()).toBe("回合已开始后出错。");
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
