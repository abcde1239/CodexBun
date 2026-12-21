// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { SavedChatDraft } from "@renderer/features/threads/hooks/useChatRouteState";
import { Chat } from "@renderer/features/threads/components/Chat";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";
import {
  getConversationHistory,
  listRecoveredQueue,
  removeRecoveredQueue,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import type { RestoredTurn } from "@shared/conversation/conversation";

const probe = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/services/platform/electrobun")>()),
  isDesktop: true,
  getDesktopRpc: async () => ({ request: { getThreadOccupancy: probe } }),
}));
vi.mock("@renderer/features/composer/hooks/useApprovalAvailability", () => ({
  permissionAvailable: () => true,
  useApprovalAvailability: () => ({ status: "ready", modes: ["read-only"] }),
}));
vi.mock("@renderer/features/composer/components/Composer", () => ({ Composer: () => null }));
vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  listRecoveredQueue: vi.fn(),
  removeRecoveredQueue: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(),
}));

const workspacePath = "D:\\示例项目";
const threadId = "saved-thread";
const turnId = "original-turn";
const history: RestoredTurn[] = [
  { threadId, turnId, prompt: "原消息", status: "completed", events: [] },
];
const origin = { workspacePath, threadId, turnId, requestId: "original-request" };
const paused = { id: "paused", origin, text: "未发送的消息", images: [] };
const list = vi.mocked(listRecoveredQueue);
const remove = vi.mocked(removeRecoveredQueue);
const submit = vi.mocked(submitMessage);
const subscribe = vi.mocked(subscribeConversation);
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getConversationHistory).mockResolvedValue(history);
  list.mockResolvedValue([]);
  submit.mockImplementation(async ({ requestId }) => ({ requestId }));
  subscribe.mockReturnValue(() => {});
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(props: Partial<ComponentProps<typeof Chat>> = {}) {
  await act(async () => root.render(<Chat workspacePath={workspacePath} {...props} />));
}

const queue = () => container.querySelector('[aria-label="排队消息"]');
const button = (label: string) =>
  [...(queue()?.querySelectorAll("button") ?? [])].find(
    (entry) => entry.getAttribute("aria-label") === label,
  )!;

async function openRemoveMenu() {
  await act(async () => button("更多队列操作").click());
  return document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="移除"]')!;
}

// Live-stream tests do not cover restart hydration, including image URLs without text.
test("restores only owned rows without replay and sends an image-only row on request", async () => {
  const images = ["data:image/png;base64,AA=="];
  list.mockResolvedValue([
    { ...paused, text: "", images },
    { ...paused, text: "重复消息" },
    { ...paused, id: "foreign-thread", origin: { ...origin, threadId: "other-thread" } },
    { ...paused, id: "foreign-workspace", origin: { ...origin, workspacePath: "D:\\其他项目" } },
  ]);
  await render();

  expect(list).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledWith({ workspacePath, threadId });
  expect(queue()?.querySelectorAll("li")).toHaveLength(1);
  expect(queue()?.textContent).toContain("1 张图片");
  expect(queue()?.textContent).toContain("队列已暂停，可手动发送。");
  expect(submit).not.toHaveBeenCalled();

  await act(async () => button("发送").click());
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith({
    workspacePath,
    requestId: expect.any(String),
    expectedThreadId: threadId,
    recoveredQueueId: paused.id,
    permissionMode: "read-only",
    text: "",
    images,
  });
  expect(queue()?.querySelectorAll("li")).toHaveLength(1);
  const [{ requestId }] = submit.mock.calls[0];
  const receive = subscribe.mock.lastCall![0];
  await act(async () =>
    receive({ workspacePath, requestId, event: { type: "turn", threadId, turnId: "new-turn" } }),
  );
  expect(queue()).toBeNull();
});

// The live cancellation path cannot prove that a paused row stays visible until durable removal.
test("uses the selected draft key for empty history and waits for durable removal", async () => {
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  list.mockResolvedValue([paused]);
  remove.mockRejectedValueOnce(new Error("删除失败"));
  let confirmRemoval!: (result: { removed: true }) => void;
  remove.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirmRemoval = resolve;
      }),
  );
  await render({
    workspaceName: "示例项目",
    threadDraft: { key: JSON.stringify([workspacePath, threadId]), threadId, drafts: new Map() },
  });
  expect(container.querySelector(".project-welcome h3")?.textContent).toContain("示例项目");
  expect(list).toHaveBeenCalledWith({ workspacePath, threadId });
  expect(button("发送").disabled).toBe(false);

  let removeAction = await openRemoveMenu();
  await act(async () => removeAction.click());
  expect(queue()?.textContent).toContain(paused.text);
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe(
    "未能移除未发送的消息，请重试。",
  );
  removeAction = await openRemoveMenu();
  await act(async () => removeAction.click());
  expect(remove).toHaveBeenNthCalledWith(2, { workspacePath, threadId, id: paused.id });
  expect(queue()?.textContent).toContain(paused.text);
  expect((await openRemoveMenu()).getAttribute("aria-disabled")).toBe("true");

  await act(async () => confirmRemoval({ removed: true }));
  expect(queue()).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

test("explicitly replays a recovered file-only row and projects the file name into the new turn", async () => {
  const attachments = [{ name: "report.csv", mimeType: "text/csv", base64: "YSxiCg==" }];
  list.mockResolvedValue([{ ...paused, text: "", attachments }]);
  await render();
  expect(queue()?.textContent).toContain("report.csv");
  expect(submit).not.toHaveBeenCalled();
  await act(async () => button("发送").click());
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    requestId: expect.any(String),
    expectedThreadId: threadId,
    recoveredQueueId: paused.id,
    permissionMode: "read-only",
    text: "",
    attachments,
  });
  expect(container.querySelector(".chat-user-message .user-file-attachment")?.textContent).toBe(
    "report.csv",
  );
});

test.each([true, false])(
  "restores text-only steers in order when offsets are available (%s)",
  async (withOffsets) => {
    const target = { threadId, turnId };
    vi.mocked(getConversationHistory).mockResolvedValue([
      {
        ...history[0],
        prompt: "First\nSteer @calendar\nAgain",
        promptBreaks: [6, 22],
        resourceLabels: [
          { kind: "apps", name: "calendar", start: 12, presentation: { displayName: "Calendar" } },
        ],
        ...(withOffsets ? { promptEventOffsets: [2, 3] } : {}),
        events: [
          { ...target, type: "delta", itemId: "one", text: "Before" },
          { ...target, type: "message", itemId: "one", text: "Before steer" },
          { ...target, type: "message", itemId: "two", text: "Between steers" },
          { ...target, type: "message", itemId: "three", text: "After steers" },
        ],
      },
    ]);
    await render();
    expect(
      [...container.querySelectorAll(".chat-user-prompt, .chat-reply")].map(
        (row) => row.textContent,
      ),
    ).toEqual(
      withOffsets
        ? [
            "First",
            "Before steer",
            "本回合补充：Steer Calendar",
            "Between steers",
            "本回合补充：Again",
            "After steers",
          ]
        : ["First\nSteer Calendar\nAgain", "Before steer", "Between steers", "After steers"],
    );
    expect(container.querySelector(".chat-user-prompt .resource-mention")?.textContent).toBe(
      "Calendar",
    );
  },
);

test("history places attachment-only messages after the original user message", async () => {
  vi.mocked(getConversationHistory).mockResolvedValue([
    {
      ...history[0],
      prompt: "First\n\nLast",
      promptBreaks: [6, 7],
      fileAttachments: [
        { name: "first.txt", index: 0 },
        { name: "second.bin", index: 1, messageIndex: 1 },
      ],
      imageCount: 1,
      imageAttachments: [{ name: "last.png", index: 0, messageIndex: 2 }],
    },
  ]);
  await render();
  expect(container.querySelector(".chat-user-message")?.textContent).toBe("first.txtFirst");
  expect(container.querySelectorAll(".user-attachments")[1]?.textContent).toContain("second.bin");
  expect(container.querySelectorAll(".user-attachments")[2]?.textContent).toContain("last.png");
});

test.each([
  { scenario: "text and a file", original: "第一行🙂\nSecond line", hasImage: false },
  { scenario: "text, image and file", original: "Original mixed message", hasImage: true },
  { scenario: "image and file only", original: "", hasImage: true },
])(
  "restores a first message with $scenario separately from a text-only steer",
  async ({ original, hasImage }) => {
    const steer = "Text-only steer\nkeeps its line break";
    vi.mocked(getConversationHistory).mockResolvedValue([
      {
        ...history[0],
        prompt: `${original}\n${steer}`,
        promptBreaks: [original.length + 1],
        ...(hasImage
          ? { imageCount: 1, imageAttachments: [{ name: "original.png", index: 0 }] }
          : {}),
        fileAttachments: [{ name: "original.txt", index: 0 }],
      },
    ]);
    await render();
    const messages = [...container.querySelectorAll(".chat-user-message")];
    expect(messages).toHaveLength(2);
    expect(messages[0].querySelector(".chat-user-prompt")?.textContent).toBe(original || undefined);
    expect(
      [...messages[0].querySelectorAll(".user-attachment-image")].map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(hasImage ? ["查看 original.png"] : []);
    expect(messages[0].querySelector(".user-file-attachment")?.textContent).toBe("original.txt");
    expect(messages[1].querySelector(".chat-user-prompt")?.textContent).toBe(
      `本回合补充：${steer}`,
    );
    expect(messages[1].querySelector(".user-attachments")).toBeNull();
  },
);

// A fixed-thread chat test cannot catch reads during inactive or mismatched selection, or stale replies.
test("waits for active matching history and ignores replies from a previous selection", async () => {
  let finishHistory!: (turns: RestoredTurn[]) => void;
  vi.mocked(getConversationHistory).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishHistory = resolve;
      }),
  );
  let finishRead!: (rows: Awaited<ReturnType<typeof listRecoveredQueue>>) => void;
  list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRead = resolve;
      }),
  );
  const drafts = new Map<string, SavedChatDraft>();
  const selected = {
    threadDraft: { key: JSON.stringify([workspacePath, threadId]), threadId, drafts },
  };
  const foreign = {
    threadDraft: {
      key: JSON.stringify([workspacePath, "other-thread"]),
      threadId: "other-thread",
      drafts,
    },
  };

  await render(selected);
  expect(list).not.toHaveBeenCalled();
  await render({ ...selected, navigationPending: true });
  await act(async () => finishHistory(history));
  expect(list).not.toHaveBeenCalled();
  await render({ projectHome: true });
  expect(list).not.toHaveBeenCalled();
  await render(foreign);
  expect(list).not.toHaveBeenCalled();
  await render(selected);
  expect(list).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenLastCalledWith({ workspacePath, threadId });

  await render(foreign);
  expect(list).toHaveBeenCalledTimes(1);
  await render(selected);
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => finishRead([paused]));
  expect(queue()).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

// Restoration can race a live enqueue; ID collisions must retain the live row and its status.
test("deduplicates restored IDs without replacing a pending live entry", () => {
  const ready = chatReducer(initialChatState(workspacePath), {
    type: "historyLoaded",
    workspacePath,
    attempt: 0,
    turns: history,
  });
  const live = { id: paused.id, origin, prompt: "实时排队", imageCount: 0 };
  const recovered = {
    ...live,
    id: "recovered",
    prompt: paused.text,
    recovered: true as const,
    abandoned: true,
  };
  const next = chatReducer(
    { ...ready, queue: [live] },
    {
      type: "restoreQueuedDrafts",
      threadId,
      entries: [{ ...recovered, id: live.id }, recovered, recovered],
    },
  );
  expect(next.queue).toEqual([live, recovered]);
  expect(next.queue[0]).toBe(live);
});

test("shows the writer page, tolerates unknown status and reloads once after release", async () => {
  const id = "11111111-1111-1111-1111-111111111111";
  vi.mocked(getConversationHistory).mockResolvedValue([{ ...history[0], threadId: id }]);
  probe.mockResolvedValueOnce(true).mockResolvedValueOnce(null).mockResolvedValue(false);
  await render({
    route: { id: 1, foreground: true, savedThreadId: id, onRetentionChange: vi.fn() },
  });
  expect(container.textContent).toContain("其他应用正在使用此会话");
  expect(container.querySelector(".chat")).toBeNull();
  const focus = () =>
    act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
  await focus();
  expect(container.textContent).toContain("其他应用正在使用此会话");
  await focus();
  await focus();
  expect(container.querySelector(".chat")).not.toBeNull();
  expect(getConversationHistory).toHaveBeenCalledTimes(2);
  expect(submit).not.toHaveBeenCalled();
});
