// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { SIDE_CHAT_VISIBLE_TURNS, type SideChatProgress } from "@shared/conversation/sidechat";
import { publishSideChatProgress } from "@renderer/services/conversations/sidechatProgress";
import {
  forgetSideChat,
  SideChatPanel,
} from "@renderer/features/sidechat/components/SideChatPanel";
import { getGitWorktreeStatus } from "@renderer/services/projectTools/gitWorktree";
import {
  readAttachedThread,
  sendSideChat,
  resetSideChat,
} from "@renderer/services/conversations/sidechat";
import type { RestoredTurn } from "@shared/conversation/conversation";
import { answerPlanQuestion } from "@renderer/services/conversations/planMode";
import { decideCommandApproval } from "@renderer/services/conversations/conversation";

const platform = vi.hoisted(() => ({ desktop: false, readComputer: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/services/platform/electrobun")>()),
  get isDesktop() {
    return platform.desktop;
  },
  getDesktopRpc: async () => ({ request: { getScopedComputerEnabled: platform.readComputer } }),
}));

vi.mock("@renderer/services/projectTools/gitWorktree", () => ({ getGitWorktreeStatus: vi.fn() }));
vi.mock("@renderer/services/conversations/conversation", () => ({
  decideCommandApproval: vi.fn(),
}));
vi.mock("@renderer/services/conversations/planMode", () => ({ answerPlanQuestion: vi.fn() }));
vi.mock("@renderer/services/conversations/sidechat", () => ({
  readAttachedThread: vi.fn(),
  sendSideChat: vi.fn(),
  resetSideChat: vi.fn(),
}));
vi.mock("@renderer/services/permissions/mainChatPermissions", () => ({
  getMainChatPermissionModes: async () => [
    "read-only",
    "request-approval",
    "auto-review",
    "full-access",
  ],
}));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  platform.desktop = false;
  ({ container, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, container);
  vi.unstubAllGlobals();
});
const render = (path: string, hidden = false) =>
  act(async () =>
    root.render(
      <div hidden={hidden}>
        <SideChatPanel workspacePath={path} />
      </div>,
    ),
  );
const input = () => container.querySelector("textarea")!;
const edit = (text: string) =>
  act(async () => {
    editTextarea(input(), text);
  });
const click = (type: string) =>
  act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        type === "button" ? ".sidechat-menu button" : `button[type=${type}]`,
      )!
      .click(),
  );

test("tracks the host computer switch and never sends an already selected task while disabled", async () => {
  platform.desktop = true;
  platform.readComputer.mockResolvedValue(false);
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Windows");
  try {
    await act(async () =>
      root.render(<SideChatPanel workspacePath="computer-switch" conversationId="computer" />),
    );
    const suggestion = () => container.querySelector<HTMLButtonElement>(".composer-suggestion");
    const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const hostSwitch = (enabled: boolean) =>
      act(async () => {
        window.dispatchEvent(new CustomEvent("codexbun-scoped-computer", { detail: { enabled } }));
      });
    await edit("@comp");
    expect(suggestion()).toBeNull();
    await hostSwitch(true);
    expect(suggestion()).not.toBeNull();
    await act(async () => suggestion()?.click());
    await edit("@Computer open notes");
    expect(submit().disabled).toBe(false);
    await hostSwitch(false);
    expect(submit().disabled).toBe(true);
    expect(document.querySelector('.app-notification[data-type="warning"]')?.textContent).toContain(
      "电脑操控已关闭",
    );
    await click("submit");
    expect(sendSideChat).not.toHaveBeenCalled();
    await hostSwitch(true);
    vi.mocked(sendSideChat).mockResolvedValue({ text: "done" });
    await click("submit");
    expect(sendSideChat).toHaveBeenCalledWith(expect.objectContaining({ computerUse: true }));
  } finally {
    vi.restoreAllMocks();
  }
});

test("retains a dropped file on side-chat failure and sends a file-only turn on retry", async () => {
  const first = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  const retry = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat).mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  await render("side-attachment-project");
  const form = container.querySelector<HTMLFormElement>('form[aria-label="侧聊消息输入区"]')!;
  const file = new File(["side"], "notes.txt");
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"] } });
  act(() => {
    form.dispatchEvent(drop);
  });
  expect(form.querySelector('.loading-skeleton[data-scene="control"]')).not.toBeNull();
  await vi.waitFor(() => expect(form.querySelector(".composer-attachment")).not.toBeNull());
  expect(form.querySelector('.loading-skeleton[data-scene="control"]')).toBeNull();
  await click("submit");
  expect(form.querySelector(".composer-attachment")).toBeNull();
  expect(container.querySelector(".sidechat-turn .user-file-attachment")?.textContent).toBe(
    "notes.txt",
  );
  await act(async () => first.reject(new Error("附件未接收")));
  expect(container.querySelector(".sidechat-turn")).toBeNull();
  expect(form.querySelector(".composer-attachment-name")?.textContent).toBe("notes.txt");

  await click("submit");
  expect(vi.mocked(sendSideChat)).toHaveBeenLastCalledWith({
    workspacePath: "side-attachment-project",
    requestId: expect.any(String),
    text: "",
    attachments: [{ name: "notes.txt", mimeType: "application/octet-stream", base64: "c2lkZQ==" }],
  });
  await act(async () => retry.resolve({ text: "已读取附件" }));
  expect(form.querySelector(".composer-attachment")).toBeNull();
  expect(container.querySelector(".sidechat-turn .user-file-attachment")?.textContent).toBe(
    "notes.txt",
  );
});

test("shows a mixed side-chat input before its reply and restores it above a later text-only message", async () => {
  const workspacePath = "side-mixed-input";
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ text: "Second reply", threadId: "side-thread" });
  const mount = () =>
    act(async () =>
      root.render(<SideChatPanel workspacePath={workspacePath} conversationId="mixed" />),
    );
  await mount();
  await edit("Side original");
  const files = [
    new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], "side.png", { type: "image/png" }),
    new File(["side"], "side.txt", { type: "text/plain" }),
  ];
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const readFinished = Promise.withResolvers<void>();
  class NotifyingReader extends FileReader {
    override readAsDataURL(file: Blob) {
      if (file === files[1])
        this.addEventListener("loadend", () => readFinished.resolve(), { once: true });
      super.readAsDataURL(file);
    }
  }
  vi.stubGlobal("FileReader", NotifyingReader);
  await act(async () => {
    Object.defineProperty(picker, "files", { value: files });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await readFinished.promise;
  });
  expect(container.querySelectorAll(".composer-attachment")).toHaveLength(2);
  await click("submit");
  const messages = () => [...container.querySelectorAll(".sidechat-turn .chat-user-message")];
  function expectOriginal() {
    const first = messages()[0];
    expect(first.querySelector(".chat-prompt")?.textContent).toBe("Side original");
    expect(first.querySelector(".user-attachment-image img")?.getAttribute("alt")).toBe("side.png");
    expect(first.querySelector(".user-file-attachment")?.textContent).toBe("side.txt");
  }
  expectOriginal();
  expect(container.querySelector(".sidechat-turn .chat-reply")).toBeNull();
  expect(sendSideChat).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      workspacePath,
      conversationId: "mixed",
      text: "Side original",
      images: ["data:image/png;base64,iVBORw0KGgo="],
      attachments: [{ name: "side.txt", mimeType: "text/plain", base64: "c2lkZQ==" }],
    }),
  );
  await act(async () => pending.resolve({ text: "First reply", threadId: "side-thread" }));
  await edit("Follow-on without attachments");
  await click("submit");
  await act(async () => root.render(null));
  await mount();
  expect(messages()).toHaveLength(2);
  expectOriginal();
  expect(messages()[1].querySelector(".chat-prompt")?.textContent).toBe(
    "Follow-on without attachments",
  );
  expect(messages()[1].querySelector(".user-attachments")).toBeNull();
});

test("keeps two side summaries separate through reverse completion, hiding, and reopening", async () => {
  const openChanges = vi.fn();
  vi.mocked(getGitWorktreeStatus).mockResolvedValue({
    isRepository: true,
    branch: "main",
    entries: [],
    truncated: false,
  });
  const alpha = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  const beta = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat).mockImplementation((request) =>
    request.conversationId === "alpha" ? alpha.promise : beta.promise,
  );
  const show = (selected: string, includeAlpha = true) =>
    act(async () =>
      root.render(
        <>
          {includeAlpha && (
            <div key="alpha" id="alpha" hidden={selected !== "alpha"}>
              <SideChatPanel
                workspacePath="summary-project"
                conversationId="alpha"
                active={selected === "alpha"}
              />
            </div>
          )}
          <div key="beta" id="beta" hidden={selected !== "beta"}>
            <SideChatPanel
              workspacePath="summary-project"
              workspaceName="Demo"
              onOpenChanges={openChanges}
              conversationId="beta"
              active={selected === "beta"}
            />
          </div>
        </>,
      ),
    );
  const send = async (id: string) => {
    await act(async () => {
      const editor = container.querySelector<HTMLTextAreaElement>(`#${id} textarea`)!;
      editTextarea(editor, id);
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`#${id} button[type="submit"]`)!.click(),
    );
  };
  const trigger = (id: string) =>
    container.querySelector<HTMLButtonElement>(`#${id} [aria-label="侧聊摘要"]`)!;
  const report = (id: string) => container.querySelector(`#${id} .thread-summary`)?.textContent;
  await show("alpha");
  await send("alpha");
  await show("beta");
  await send("beta");
  const requests = vi.mocked(sendSideChat).mock.calls.map(([request]) => request);
  expect(
    requests.map(({ conversationId, permissionMode, expectedThreadId }) => [
      conversationId,
      permissionMode,
      expectedThreadId,
    ]),
  ).toEqual([
    ["alpha", "request-approval", null],
    ["beta", "request-approval", null],
  ]);
  await act(async () =>
    beta.resolve({
      text: "beta response",
      threadId: "engine-beta",
      summary: { files: ["beta.txt"], servers: [], children: [] },
    }),
  );
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await act(async () => trigger("beta").click());
  const repo = [
    ...container.querySelectorAll<HTMLButtonElement>("#beta .thread-summary button"),
  ].find((button) => button.textContent === "Demo · main")!;
  await act(async () => repo.click());
  expect(openChanges).toHaveBeenCalledOnce();
  await act(async () =>
    publishSideChatProgress({
      workspacePath: "summary-project",
      requestId: requests[0].requestId!,
      conversationId: "beta",
      threadId: "engine-beta",
      turnId: "beta",
      text: "wrong conversation",
      summary: { files: ["wrong.txt"], servers: [], children: [] },
    }),
  );
  await act(async () =>
    alpha.resolve({
      text: "alpha response",
      threadId: "engine-alpha",
      summary: { files: ["alpha.txt"], servers: [], children: [] },
    }),
  );
  expect(report("beta")).toContain("beta.txt");
  expect(report("beta")).not.toMatch(/alpha|wrong/);
  await show("alpha");
  await act(async () => trigger("alpha").click());
  const alphaPanel = container.querySelector<HTMLElement>("#alpha .sidechat-summary")!;
  const betaPanel = container.querySelector<HTMLElement>("#beta .sidechat-summary")!;
  expect(trigger("alpha").getAttribute("aria-controls")).toBe(alphaPanel.id);
  expect(trigger("beta").getAttribute("aria-controls")).toBe(betaPanel.id);
  expect(alphaPanel.id).not.toBe(betaPanel.id);
  expect(alphaPanel.hidden).toBe(false);
  expect(betaPanel.hidden).toBe(true);
  expect(report("alpha")).toContain("alpha.txt");
  expect(report("alpha")).not.toContain("beta.txt");
  await show("beta", false);
  expect(resetSideChat).toHaveBeenCalledWith("summary-project", "alpha", true);
  expect(trigger("beta").getAttribute("aria-expanded")).toBe("true");
  await show("alpha");
  expect(trigger("alpha").getAttribute("aria-expanded")).toBe("true");
  expect(report("alpha")).toContain("alpha.txt");
});

test("hidden tabs keep the draft; busy errors can be retried without replaying earlier messages", async () => {
  vi.mocked(sendSideChat)
    .mockRejectedValueOnce(new Error("侧聊正忙"))
    .mockResolvedValueOnce({ text: "side only" })
    .mockResolvedValueOnce({ text: "follow-up reply" });
  await render("a");
  await edit("first");
  await render("a", true);
  await render("a");
  expect(input().value).toBe("first");
  expect(sendSideChat).not.toHaveBeenCalled();
  await click("submit");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe("侧聊正忙");
  expect(input().value).toBe("first");
  await click("submit");
  expect(document.querySelector(".app-notification [role=alert]")).toBeNull();
  expect(input().value).toBe("");
  await edit("second");
  await click("submit");
  expect(container.querySelector('[role="log"]')?.textContent).toContain("side only");
  expect(sendSideChat).toHaveBeenLastCalledWith({
    workspacePath: "a",
    text: "second",
    requestId: expect.any(String),
  });
  await render("b");
  expect(container.querySelector('[role="log"]')?.textContent).toBe("");
  expect(resetSideChat).not.toHaveBeenCalled();
});

test("a side command request replaces the input and restores its draft after the scoped decision", async () => {
  const reply = Promise.withResolvers<{ text: string }>();
  vi.mocked(sendSideChat).mockReturnValue(reply.promise);
  await act(async () =>
    root.render(<SideChatPanel workspacePath="approval-project" conversationId="approval-side" />),
  );
  await edit("run command");
  await click("submit");
  await edit("next draft");
  const { requestId } = vi.mocked(sendSideChat).mock.calls[0][0];
  const progress = {
    workspacePath: "approval-project",
    conversationId: "approval-side",
    requestId: requestId!,
    threadId: "side-thread",
    turnId: "side-turn",
    text: "waiting",
  };
  await act(async () =>
    publishSideChatProgress({
      ...progress,
      approvals: [
        {
          type: "commandApprovalRequested",
          approvalKey: "side-key",
          itemId: "command-item",
          threadId: progress.threadId,
          turnId: progress.turnId,
          command: "Get-Content answer.cjs",
          reason: "读取验收夹具",
          cwd: progress.workspacePath,
          hasRuleSuggestion: false,
        },
      ],
    }),
  );
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector(".approval-command code")?.textContent).toBe(
    "Get-Content answer.cjs",
  );
  expect(container.querySelector<HTMLDetailsElement>(".approval-reason")?.open).toBe(false);
  const accept = container.querySelector<HTMLButtonElement>(".approval-accept")!;
  await act(async () => accept.click());
  expect(decideCommandApproval).toHaveBeenCalledExactlyOnceWith({
    workspacePath: progress.workspacePath,
    requestId,
    threadId: progress.threadId,
    turnId: progress.turnId,
    approvalKey: "side-key",
    itemId: "command-item",
    decision: "accept",
  });
  expect(accept.disabled).toBe(true);
  await act(async () => publishSideChatProgress({ ...progress, approvals: [] }));
  expect(input().value).toBe("next draft");
  expect(sendSideChat).toHaveBeenCalledTimes(1);
  await act(async () => reply.resolve({ text: "done" }));
});

test.each(["reset", "switch"])(
  "late replies after %s do not enter the next conversation",
  async (mode) => {
    const late = Promise.withResolvers<{ text: string }>();
    vi.mocked(sendSideChat).mockReturnValue(late.promise);
    await render("a");
    await edit("old draft");
    await click("submit");
    const pending = container.querySelector('[role="status"] .activity-sweep');
    expect(pending?.textContent).toBe("正在思考");
    const requestId = vi.mocked(sendSideChat).mock.calls[0][0].requestId!;
    const progress = {
      workspacePath: "a",
      requestId,
      threadId: "side",
      turnId: "turn",
      text: "first fragment",
    };
    const log = () => container.querySelector('[role="log"]')!.textContent;
    expect(log()).toContain("old draft");
    expect(input().value).toBe("");
    await act(async () => publishSideChatProgress(progress));
    expect(log()).toContain("first fragment");
    for (const different of [
      { workspacePath: "b" },
      { requestId: "stale" },
      { threadId: "main" },
      { turnId: "previous" },
    ]) {
      await act(async () => publishSideChatProgress({ ...progress, ...different, text: "other" }));
      expect(log()).not.toContain("other");
    }
    if (mode === "reset") {
      await click("button");
      expect(resetSideChat).toHaveBeenCalledWith("a");
    } else await render("b");
    await act(async () => publishSideChatProgress(progress));
    expect(log()).toBe("");
    await edit("new draft");
    await act(async () => late.resolve({ text: "old secret" }));
    expect(input().value).toBe("new draft");
    expect(container.querySelector('[role="status"] .activity-sweep')).toBeNull();
    expect(container.querySelector('[role="log"]')?.textContent).toBe("");
    expect(sendSideChat).toHaveBeenCalledTimes(1);
  },
);

test.each(["send", "reset"])(
  "a late %s cannot clear text edited during the request",
  async (action) => {
    const late = Promise.withResolvers<{ text: string }>();
    vi.mocked(sendSideChat).mockReturnValue(late.promise);
    vi.mocked(resetSideChat).mockReturnValue(late.promise.then(() => undefined));
    await render("a");
    await edit("original");
    await click(action === "send" ? "submit" : "button");
    expect(input().readOnly || input().disabled).toBe(false);
    await edit("replacement");
    await edit("original");
    await act(async () => late.resolve({ text: "done" }));
    expect(input().value).toBe("original");
  },
);

test("only the most recent display turns remain mounted", async () => {
  vi.mocked(sendSideChat).mockResolvedValue({ text: "reply" });
  await render("a");
  for (let i = 0; i <= SIDE_CHAT_VISIBLE_TURNS; i++) {
    await edit(`question(${i})`);
    await click("submit");
  }
  const log = container.querySelector('[role="log"]')!;
  expect(log.children).toHaveLength(SIDE_CHAT_VISIBLE_TURNS);
  expect(log.textContent).not.toContain("question(0)");
  expect(log.textContent).toContain(`question(${SIDE_CHAT_VISIBLE_TURNS})`);
});

test("final receipt replaces the partial row and enables rich reply actions", async () => {
  const done = Promise.withResolvers<{ text: string }>();
  vi.mocked(sendSideChat).mockReturnValue(done.promise);
  await render("a");
  await edit("hello");
  await click("submit");
  const progress = {
    workspacePath: "a",
    requestId: vi.mocked(sendSideChat).mock.calls[0][0].requestId!,
    threadId: "side",
    turnId: "t",
    text: "partial",
  };
  await act(async () => publishSideChatProgress(progress));
  expect(container.querySelector('[aria-label="复制回复"]')).toBeNull();
  await act(async () => done.resolve({ text: "settled" }));
  await act(async () => publishSideChatProgress(progress));
  const log = container.querySelector('[role="log"]')!;
  expect(log.children).toHaveLength(1);
  expect(log.textContent).toContain("settled");
  expect(log.textContent).not.toContain("partial");
  expect(log.querySelector('[aria-label="复制回复"]')).not.toBeNull();
});

test.each(["reset", "detach"])(
  "ordinary side questions are scoped to their active turn and leave no card after %s",
  async (mode) => {
    const reply = Promise.withResolvers<{ text: string }>();
    const workspacePath = "question-project";
    const conversationId = `question-tab-${mode}`;
    const show = (active: boolean, present = true) =>
      act(async () =>
        root.render(
          <div hidden={!active}>
            {present && <SideChatPanel {...{ workspacePath, conversationId, active }} />}
          </div>,
        ),
      );
    vi.mocked(sendSideChat).mockReturnValue(reply.promise);
    await show(true);
    await edit("ask inside the side tab");
    await click("submit");
    await edit("next draft");
    const threadId = "question-thread";
    const turnId = "question-turn";
    const itemId = "question-item";
    const questionKey = "question-key";
    const { requestId } = vi.mocked(sendSideChat).mock.calls[0][0];
    const progress: SideChatProgress = {
      workspacePath,
      conversationId,
      requestId: requestId!,
      text: "partial",
      threadId,
      turnId,
      questions: [
        {
          type: "planQuestionRequested",
          mode: "default",
          threadId,
          turnId,
          itemId,
          questionKey,
          questions: [
            {
              id: "scope",
              header: "范围",
              question: "选择处理范围",
              options: [{ label: "当前", description: "仅此文件" }],
              allowOther: true,
            },
          ],
        },
      ],
    };
    const push = (message: SideChatProgress) => act(async () => publishSideChatProgress(message));
    const card = () =>
      container.querySelector<HTMLFormElement>(
        ".sidechat > .plan-questions-slot > .plan-questions",
      );
    const editor = () =>
      container.querySelector<HTMLFormElement>('form[aria-label="侧聊消息输入区"]');
    await push({ ...progress, questions: [] });
    for (const scope of [
      { conversationId: "other-tab" },
      { workspacePath: "other-project" },
      { threadId: "other-thread" },
      { turnId: "previous-turn" },
      { requestId: "other-request" },
      { questions: [{ ...progress.questions![0], threadId: "mismatched-card" }] },
    ]) {
      await push({ ...progress, ...scope });
      expect(card()).toBeNull();
    }
    await push(progress);
    expect(card()?.querySelector("h3")?.textContent).toBe("选择处理范围");
    expect(editor()).toBeNull();
    expect(container.querySelector(".sidechat-log .plan-questions")).toBeNull();
    expect(container.querySelector('[role="status"].chat-sr-only')?.textContent).toBe(
      "等待回答问题",
    );
    expect(container.querySelector('[role="log"]')?.getAttribute("aria-busy")).toBe("false");
    expect(container.querySelector(".activity-sweep")).toBeNull();
    const custom = card()!.querySelector<HTMLTextAreaElement>('textarea[aria-label="自定义回答"]')!;
    await act(async () => custom.focus());
    expect(document.activeElement).toBe(custom);
    await edit("保留侧聊答案");
    await push({
      ...progress,
      approvals: [
        {
          type: "fileApprovalRequested",
          threadId,
          turnId,
          itemId: "patch",
          approvalKey: "confirm-patch",
          changes: [],
          reason: "确认修改",
        },
      ],
    });
    expect(container.querySelector(".sidechat > .file-approval")).not.toBeNull();
    expect(card()?.closest("[hidden]")).not.toBeNull();
    expect(custom.matches(":disabled")).toBe(true);
    expect(editor()).toBeNull();
    await push({ ...progress, approvals: [] });
    expect(card()?.closest("[hidden]")).toBeNull();
    expect(card()?.querySelector("textarea")).toBe(custom);
    expect(custom.value).toBe("保留侧聊答案");
    await push({ ...progress, text: "more streaming text" });
    expect(custom.value).toBe("保留侧聊答案");
    await show(false);
    expect(custom.matches(":disabled")).toBe(true);
    await show(true);
    expect(custom.matches(":disabled")).toBe(false);
    expect(custom.value).toBe("保留侧聊答案");
    await act(async () => custom.focus());
    expect(document.activeElement).toBe(custom);
    const submit = card()!.querySelector("button")!;
    await act(async () => submit.click());
    expect(answerPlanQuestion).toHaveBeenCalledExactlyOnceWith({
      workspacePath,
      requestId,
      threadId,
      turnId,
      itemId,
      questionKey,
      answers: { scope: "保留侧聊答案" },
    });
    expect(submit.disabled).toBe(true);
    expect(editor()).toBeNull();
    expect(container.querySelector(".answered-questions")).toBeNull();
    await push({ ...progress, questions: [] });
    expect(container.querySelector(".answered-questions")).toBeNull();
    expect(card()).toBeNull();
    expect(input().value).toBe("next draft");

    await push({
      ...progress,
      questions: [{ ...progress.questions![0], questionKey: "next-question" }],
    });
    expect(card()).not.toBeNull();
    if (mode === "reset") {
      await click("button");
      expect(resetSideChat).toHaveBeenCalledWith(workspacePath, conversationId);
    } else {
      await show(false, false);
      expect(resetSideChat).toHaveBeenCalledWith(workspacePath, conversationId, true);
      await show(true);
    }
    await push(progress);
    await act(async () => reply.resolve({ text: "late old reply" }));
    expect(card()).toBeNull();
    expect(container.textContent).not.toContain("late old reply");
  },
);

test("retains only its turn's answered snapshots and final receipt when a side tab is reopened", async () => {
  const workspacePath = "side-history-project";
  const conversationId = "side-history-tab";
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat).mockReturnValueOnce(pending.promise);
  const show = (present = true) =>
    act(async () =>
      root.render(present ? <SideChatPanel {...{ workspacePath, conversationId }} /> : null),
    );
  await show();
  await edit("有两个问题的侧聊");
  await click("submit");
  const { requestId } = vi.mocked(sendSideChat).mock.calls[0][0];
  const progress = {
    workspacePath,
    conversationId,
    requestId: requestId!,
    threadId: "side-thread",
    turnId: "turn",
    text: "正在处理",
  };
  const first = { itemId: "first", questions: [{ question: "处理哪里？", answer: "文档" }] };
  const second = {
    itemId: "second",
    questions: [{ question: "保留哪些？", answer: "版本\n作者" }],
  };
  const push = (message: SideChatProgress) => act(async () => publishSideChatProgress(message));
  await push(progress);
  await push({ ...progress, requestId: "other-request", answeredQuestions: [second] });
  await push({ ...progress, turnId: "other-turn", answeredQuestions: [second] });
  expect(container.querySelector(".answered-questions")).toBeNull();
  await push({ ...progress, answeredQuestions: [first, first] });
  const disclosure = () =>
    container.querySelector<HTMLDetailsElement>(".sidechat-turn .answered-questions");
  const mounted = disclosure()!;
  expect(mounted.open).toBe(true);
  const streaming = disclosure()!.closest(".sidechat-turn")!.querySelector(".chat-reply-plain")!;
  expect(
    disclosure()!.compareDocumentPosition(streaming) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(disclosure()?.querySelector("summary")?.textContent).toBe("已回答 1 个问题");
  await act(async () => mounted.querySelector("summary")!.click());
  expect(mounted.open).toBe(false);
  await push({ ...progress, answeredQuestions: [first, first] });
  expect(disclosure()?.open).toBe(false);
  await push({ ...progress, text: "仍在处理", answeredQuestions: [first] });
  expect(disclosure()?.open).toBe(false);
  await show();
  expect(disclosure()).toBe(mounted);
  expect(mounted.open).toBe(false);
  await act(async () =>
    pending.resolve({
      text: "已完成",
      threadId: progress.threadId,
      answeredQuestions: [first, second],
    }),
  );
  expect(disclosure()?.querySelector("summary")?.textContent).toBe("已回答 2 个问题");
  expect(disclosure()).toBe(mounted);
  expect(mounted.open).toBe(false);
  await show(false);
  await show();
  expect(disclosure()?.open).toBe(true);
  expect(disclosure()?.querySelector("summary")?.textContent).toBe("已回答 2 个问题");
  expect([...disclosure()!.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
    "文档",
    "版本\n作者",
  ]);
  const restoredTurn = disclosure()!.closest(".sidechat-turn")!;
  const final = restoredTurn.querySelector(".chat-reply")!;
  expect(final.textContent).toContain("已完成");
  expect(
    disclosure()!.compareDocumentPosition(final) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(restoredTurn.querySelectorAll(".chat-prompt")).toHaveLength(1);
  expect(disclosure()?.closest(".chat-user-message, .chat-prompt")).toBeNull();
  const next = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat).mockReturnValueOnce(next.promise);
  await edit("没有问题的侧聊");
  await click("submit");
  const nextRequestId = vi.mocked(sendSideChat).mock.lastCall![0].requestId!;
  await push({ ...progress, text: "来自上一轮的迟到消息", answeredQuestions: [first, second] });
  await push({ ...progress, requestId: nextRequestId, turnId: "next-turn", text: "下一轮进度" });
  await act(async () => next.resolve({ text: "下一轮回执", threadId: progress.threadId }));
  const turns = [...container.querySelectorAll(".sidechat-turn")];
  expect(turns).toHaveLength(2);
  expect(turns[0].textContent).toContain("已完成");
  expect(turns[0].textContent).not.toContain("下一轮回执");
  expect(turns[1].textContent).toContain("下一轮回执");
  expect(turns[1].querySelector(".answered-questions")).toBeNull();
  await show(false);
  forgetSideChat(workspacePath, conversationId);
  await show();
  expect(container.querySelector(".sidechat-turn")).toBeNull();
});

test("a side turn that fails after an answer keeps that answer with its original message", async () => {
  const workspacePath = "answered-before-failure";
  const conversationId = "failed-with-answer";
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat).mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<SideChatPanel {...{ workspacePath, conversationId }} />));
  await edit("先回答，再继续处理");
  await click("submit");
  const { requestId } = vi.mocked(sendSideChat).mock.lastCall![0];
  await act(async () =>
    publishSideChatProgress({
      workspacePath,
      conversationId,
      requestId: requestId!,
      threadId: "side",
      turnId: "failed",
      text: "部分回复",
      answeredQuestions: [{ itemId: "input", questions: [{ question: "保留吗？", answer: "是" }] }],
    }),
  );
  await act(async () => pending.reject(new Error("后续处理失败")));
  const turn = container.querySelector(".sidechat-turn");
  expect(turn?.textContent).toContain("先回答，再继续处理");
  expect(turn?.querySelector(".answered-questions > summary")?.textContent).toBe("已回答 1 个问题");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "后续处理失败",
  );
});

function restoredTurn(threadId: string, turnId: string, historyBefore?: string): RestoredTurn {
  return {
    threadId,
    turnId,
    historyBefore,
    status: "completed",
    prompt: `prompt ${turnId}`,
    events: [
      { type: "delta", threadId, turnId, itemId: "reply", text: "partial" },
      { type: "message", threadId, turnId, itemId: "reply", text: `reply ${turnId}` },
    ],
  };
}

const attachedProps = {
  workspacePath: "attached-project",
  conversationId: "attached-tab",
  parentThreadId: "parent",
};
const turnPrompts = () =>
  [...container.querySelectorAll(".sidechat-turn .chat-prompt")].map((node) => node.textContent);

test("hydrates on first open, prepends earlier history, and continues with scoped approvals", async () => {
  const history = Promise.withResolvers<RestoredTurn[]>();
  vi.mocked(readAttachedThread)
    .mockReturnValueOnce(history.promise)
    .mockResolvedValueOnce([restoredTurn("saved", "older")]);
  const reply = Promise.withResolvers<{ threadId: string; text: string }>();
  vi.mocked(sendSideChat).mockReturnValue(reply.promise);
  const onThreadBound = vi.fn();
  const changed = vi.fn();
  window.addEventListener("codexbun:attached-threads-changed", changed);
  const show = (active: boolean) =>
    act(async () =>
      root.render(
        <SideChatPanel
          {...attachedProps}
          attachedThreadId="saved"
          {...{ active, onThreadBound }}
        />,
      ),
    );
  try {
    await show(false);
    expect(readAttachedThread).not.toHaveBeenCalled();
    await show(true);
    expect(readAttachedThread).toHaveBeenCalledExactlyOnceWith({
      workspacePath: attachedProps.workspacePath,
      parentThreadId: "parent",
      threadId: "saved",
    });
    expect(
      container.querySelector('.sidechat-log[aria-busy="true"] .loading-skeleton'),
    ).not.toBeNull();
    await act(async () =>
      history.resolve([
        restoredTurn("saved", "newer", "older-cursor"),
        { ...restoredTurn("saved", "failed"), status: "failed", events: [], durationMs: 1000 },
        { ...restoredTurn("saved", "interrupted"), status: "interrupted" },
        { ...restoredTurn("saved", "unknown"), status: "unknown", events: [] },
      ]),
    );
    const newerPrompts = ["prompt newer", "prompt failed", "prompt interrupted", "prompt unknown"];
    expect(turnPrompts()).toEqual(newerPrompts);
    const [completed, failed, interrupted, unknown] = container.querySelectorAll(".sidechat-turn");
    const outcome = (turn: Element) => turn.querySelector(".sidechat-turn-status")?.textContent;
    expect(outcome(completed)).toBeUndefined();
    expect(completed.querySelector(".chat-reply")?.textContent).toBe("助手：reply newer");
    expect(outcome(failed)).toBe("请求失败");
    expect(failed.querySelector(".chat-reply")).toBeNull();
    expect(outcome(interrupted)).toBe("回复已中断");
    expect(interrupted.querySelector(".chat-reply")?.textContent).toBe("助手：reply interrupted");
    expect(outcome(unknown)).toBe("回复状态待核实");
    expect(unknown.querySelector(".chat-reply")).toBeNull();
    expect(container.querySelector(".sidechat-turn time")).toBeNull();
    expect(onThreadBound).toHaveBeenCalledExactlyOnceWith("saved");
    expect(changed).not.toHaveBeenCalled();
    await show(false);
    await show(true);
    expect(readAttachedThread).toHaveBeenCalledTimes(1);
    await act(async () => container.querySelector<HTMLButtonElement>(".sidechat-earlier")!.click());
    expect(readAttachedThread).toHaveBeenLastCalledWith({
      workspacePath: attachedProps.workspacePath,
      parentThreadId: "parent",
      threadId: "saved",
      before: "older-cursor",
    });
    expect(turnPrompts()).toEqual(["prompt older", ...newerPrompts]);
    await edit("continue");
    await click("submit");
    expect(sendSideChat).toHaveBeenCalledWith(
      expect.objectContaining({
        parentThreadId: "parent",
        expectedThreadId: "saved",
        text: "continue",
      }),
    );
    const requestId = vi.mocked(sendSideChat).mock.calls[0][0].requestId!;
    const progress = {
      ...attachedProps,
      requestId,
      threadId: "saved",
      turnId: "live",
      text: "working",
    };
    const approval = {
      type: "commandApprovalRequested" as const,
      threadId: "saved",
      turnId: "live",
      itemId: "command",
      approvalKey: "key",
      command: "Get-Content fixture.txt",
      reason: null,
      cwd: attachedProps.workspacePath,
      hasRuleSuggestion: false,
    };
    await act(async () =>
      publishSideChatProgress({ ...progress, threadId: "wrong", approvals: [approval] }),
    );
    expect(container.querySelector(".approval-accept")).toBeNull();
    await act(async () => publishSideChatProgress({ ...progress, approvals: [approval] }));
    await act(async () => container.querySelector<HTMLButtonElement>(".approval-accept")!.click());
    expect(decideCommandApproval).toHaveBeenCalledExactlyOnceWith({
      workspacePath: attachedProps.workspacePath,
      requestId,
      threadId: "saved",
      turnId: "live",
      itemId: "command",
      approvalKey: "key",
      decision: "accept",
    });
    await act(async () => reply.resolve({ threadId: "saved", text: "continued" }));
    expect(turnPrompts()).toEqual(["prompt older", ...newerPrompts, "continue"]);
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("codexbun:attached-threads-changed", changed);
  }
});

test.each(["switch", "reset", "close"] as const)(
  "ignores a late attached read after %s",
  async (mode) => {
    const history = Promise.withResolvers<RestoredTurn[]>();
    vi.mocked(readAttachedThread).mockReturnValueOnce(history.promise);
    vi.mocked(readAttachedThread).mockResolvedValueOnce([restoredTurn("second", "second")]);
    const onThreadBound = vi.fn();
    const onThreadReset = vi.fn();
    const show = (attachedThreadId?: string) =>
      act(async () =>
        root.render(
          attachedThreadId ? (
            <SideChatPanel
              {...attachedProps}
              {...{ attachedThreadId, onThreadBound, onThreadReset }}
            />
          ) : null,
        ),
      );
    await show("saved");
    if (mode === "reset") {
      await click("button");
      expect(onThreadReset).toHaveBeenCalledTimes(1);
      await edit("fresh");
      vi.mocked(sendSideChat).mockResolvedValue({ threadId: "fresh", text: "new answer" });
      await click("submit");
      expect(sendSideChat).toHaveBeenCalledWith(
        expect.objectContaining({
          parentThreadId: "parent",
          expectedThreadId: null,
        }),
      );
    } else await show(mode === "switch" ? "second" : undefined);
    await act(async () => history.resolve([restoredTurn("saved", "stale")]));
    expect(onThreadBound).not.toHaveBeenCalledWith("saved");
    expect(turnPrompts()).toEqual(
      mode === "switch" ? ["prompt second"] : mode === "reset" ? ["fresh"] : [],
    );
  },
);

test("notifies once on a new bind and again on completion, without reloading the echoed ID", async () => {
  const reply = Promise.withResolvers<{ threadId: string; text: string }>();
  vi.mocked(sendSideChat).mockReturnValue(reply.promise);
  const onThreadBound = vi.fn();
  const changed = vi.fn();
  window.addEventListener("codexbun:attached-threads-changed", changed);
  const show = (attachedThreadId?: string) =>
    act(async () =>
      root.render(<SideChatPanel {...attachedProps} {...{ attachedThreadId, onThreadBound }} />),
    );
  try {
    await show();
    await edit("begin");
    await click("submit");
    const requestId = vi.mocked(sendSideChat).mock.calls[0][0].requestId!;
    await act(async () =>
      publishSideChatProgress({
        ...attachedProps,
        requestId,
        threadId: "new-bound",
        text: "",
      }),
    );
    expect(onThreadBound).toHaveBeenCalledExactlyOnceWith("new-bound");
    expect(changed).toHaveBeenCalledTimes(1);
    await show("new-bound");
    expect(readAttachedThread).not.toHaveBeenCalled();
    await act(async () => reply.resolve({ threadId: "new-bound", text: "answer" }));
    expect(changed).toHaveBeenCalledTimes(2);
    expect(onThreadBound).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".chat-reply")?.textContent).toBe("助手：answer");
  } finally {
    window.removeEventListener("codexbun:attached-threads-changed", changed);
  }
});

test("retries a foreign history result without enabling sends or binding it", async () => {
  vi.mocked(readAttachedThread)
    .mockResolvedValueOnce([restoredTurn("different-thread", "not-ours")])
    .mockResolvedValueOnce([]);
  const onThreadBound = vi.fn();
  await act(async () =>
    root.render(
      <SideChatPanel {...attachedProps} attachedThreadId="saved" onThreadBound={onThreadBound} />,
    ),
  );
  expect(onThreadBound).not.toHaveBeenCalled();
  expect(turnPrompts()).toEqual([]);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("不匹配");
  await edit("after retry");
  await click("submit");
  expect(sendSideChat).not.toHaveBeenCalled();
  await act(async () => container.querySelector<HTMLButtonElement>(".sidechat-earlier")!.click());
  expect(onThreadBound).toHaveBeenCalledExactlyOnceWith("saved");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("a closed attached turn cannot refresh, bind, or complete into its replacement", async () => {
  const reply = Promise.withResolvers<{ threadId: string; text: string }>();
  vi.mocked(readAttachedThread).mockResolvedValueOnce([restoredTurn("saved", "initial")]);
  vi.mocked(sendSideChat).mockReturnValue(reply.promise);
  const onThreadBound = vi.fn();
  const changed = vi.fn();
  window.addEventListener("codexbun:attached-threads-changed", changed);
  try {
    await act(async () =>
      root.render(
        <SideChatPanel {...attachedProps} attachedThreadId="saved" onThreadBound={onThreadBound} />,
      ),
    );
    await edit("continuation");
    await click("submit");
    await act(async () => root.render(null));
    expect(resetSideChat).toHaveBeenCalledWith(
      attachedProps.workspacePath,
      attachedProps.conversationId,
      true,
    );
    await act(async () =>
      root.render(<SideChatPanel {...attachedProps} onThreadBound={onThreadBound} />),
    );
    await act(async () => reply.resolve({ threadId: "saved", text: "late answer" }));
    expect(changed).not.toHaveBeenCalled();
    expect(onThreadBound).toHaveBeenCalledExactlyOnceWith("saved");
    expect(turnPrompts()).toEqual([]);
  } finally {
    window.removeEventListener("codexbun:attached-threads-changed", changed);
  }
});

test("message drops append a quote once and ordinary text stays native", async () => {
  await render("drop-quote");
  await edit("existing");
  const field = input();
  const drop = (type: string) => {
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: [type], files: [], getData: () => "one\ntwo" },
    });
    field.dispatchEvent(event);
    return event.defaultPrevented;
  };
  await act(async () => {
    expect(drop("text/plain")).toBe(false);
    expect(drop("application/x-codexbun-message-quote")).toBe(true);
  });
  expect(field.value).toBe("existing\n> one\n> two\n\n");
  expect(sendSideChat).not.toHaveBeenCalled();
});
