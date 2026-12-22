// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import { CommandGroup } from "@renderer/features/threads/components/activity/CommandGroup";
import type { CommandItem } from "@renderer/features/threads/utils/timelineItems";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import { answerPlanQuestion } from "@renderer/services/conversations/planMode";
import type {
  CommandExecutionEvent,
  ConversationEvent,
  DesktopConversationEvent,
  RestoredTurn,
} from "@shared/conversation/conversation";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
}));

vi.mock("@renderer/services/conversations/planMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/services/conversations/planMode")>()),
  answerPlanQuestion: vi.fn(),
}));

const workspacePath = "D:\\示例项目";
const output = "目录列表\n[输出已截断]\n";
function command(itemId: string, patch: Partial<CommandItem> = {}): CommandItem {
  return {
    kind: "command",
    itemId,
    command: `Get-ChildItem ${itemId}`,
    cwd: workspacePath,
    status: "completed",
    output,
    exitCode: 0,
    final: true,
    ...patch,
  };
}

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
const groups = (scope: ParentNode = container) => [
  ...scope.querySelectorAll<HTMLDetailsElement>("details.command-activity:not([data-status])"),
];
const rows = (group: HTMLDetailsElement) => [
  ...group.querySelectorAll<HTMLDetailsElement>("details[data-command-id]"),
];
const summary = (detail: HTMLDetailsElement) =>
  detail.querySelector<HTMLElement>(":scope > summary")!;
const toggle = (detail: HTMLDetailsElement) =>
  act(async () => {
    const toggled = new Promise<void>((resolve) => {
      detail.addEventListener("toggle", () => resolve(), { once: true });
    });
    summary(detail).click();
    await toggled;
  });

test.each([
  { type: "completed", durationMs: 340, label: "用时 340毫秒" },
  { type: "interrupted", durationMs: 0, label: "回复已中断，已用时 0毫秒" },
] as const)(
  "renders the supplied duration only after correlated $type",
  async ({ type, durationMs, label }) => {
    vi.mocked(getConversationHistory).mockResolvedValue([]);
    vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
    await act(async () => root.render(<Chat workspacePath={workspacePath} />));
    const form = container.querySelector("form")!;
    const editor = form.querySelector("textarea")!;
    await act(async () => {
      editTextarea(editor, "检查文件。");
      form.requestSubmit();
    });
    const { requestId } = vi.mocked(submitMessage).mock.lastCall![0];
    const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
    const emit = (event: ConversationEvent, id = requestId) =>
      act(async () => receive({ workspacePath, requestId: id, event }));
    const route = { threadId: "thread", turnId: "active" };
    await emit({ ...route, type: "turn" });
    await emit({
      ...route,
      type: "commandCompleted",
      itemId: "cmd",
      command: "git status",
      cwd: workspacePath,
      status: "completed",
      aggregatedOutput: "",
      exitCode: 0,
    });
    await emit({ ...route, type, durationMs }, "unrelated-request");
    await emit({ ...route, turnId: "unrelated-turn", type, durationMs });
    const duration = () => container.querySelector(".chat-turn-duration");
    expect(duration()).toBeNull();
    await emit({ ...route, type, durationMs });
    expect(duration()?.textContent).toBe(label);
    expect(duration()?.matches("p:not([tabindex])")).toBe(true);
    expect(container.querySelector(".chat-turn-actions")).toBeNull();
    expect(duration()?.closest(".chat-turn") !== null).toBe(type === "completed");
  },
);

test("restores tool runs without absorbing replies or adjacent turns", async () => {
  function restored(turnId: string, withBreaks = false): RestoredTurn {
    const route = { threadId: "thread", turnId };
    const saved = (itemId: string): CommandExecutionEvent => ({
      ...route,
      itemId,
      type: "commandCompleted",
      command: `Get-ChildItem ${itemId}`,
      cwd: workspacePath,
      status: "completed",
      aggregatedOutput: output,
      exitCode: 0,
    });
    return {
      ...route,
      prompt: turnId,
      status: "completed",
      ...(withBreaks ? { durationMs: 3_723_000 } : {}),
      events: withBreaks
        ? [
            saved("a"),
            saved("b"),
            { ...route, itemId: "reply", type: "message", text: "检查文件。" },
            saved("c"),
            {
              ...route,
              itemId: "edit",
              type: "fileChange",
              stage: "completed",
              status: "completed",
              changes: [],
            },
            saved("d"),
          ]
        : [saved("d"), saved("e")],
    };
  }
  vi.mocked(getConversationHistory).mockResolvedValue([restored("one", true), restored("two")]);
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  const turns = [...container.querySelectorAll(".chat-turn")];
  expect(turns).toHaveLength(2);
  const time = turns[0].querySelector(".chat-turn-actions .chat-turn-time");
  expect(time?.textContent).toBe("1:02:03");
  expect(time?.getAttribute("aria-label")).toBe("用时 1小时 2分钟 3秒");
  expect(turns[0].querySelector(".chat-turn-duration")).toBeNull();
  expect(turns[1].querySelector(".chat-turn-duration, .chat-turn-actions")).toBeNull();
  expect(turns.map((turn) => groups(turn).map((group) => rows(group).length))).toEqual([
    [2, 2],
    [2],
  ]);
  const timelineClasses = ["chat-prompt", "chat-turn-actions", "command-activity", "chat-reply"];
  expect(
    [...turns[0].children]
      .flatMap((node) => (node.matches(".chat-turn-fold-row") ? [...node.children] : [node]))
      .map((node) => timelineClasses.find((name) => node.classList.contains(name)))
      .filter(Boolean),
  ).toEqual([
    "chat-prompt",
    "command-activity",
    "chat-reply",
    "command-activity",
    "chat-turn-actions",
  ]);
  expect(groups().map((group) => [group.open, summary(group).textContent])).toEqual([
    [false, "运行了命令"],
    [false, "3 项工具活动"],
    [false, "运行了命令"],
  ]);
  const first = groups()[0];
  expect(summary(first).title).toBe("共 2 条命令");
  expect(
    document.getElementById(summary(first).getAttribute("aria-describedby")!)?.textContent,
  ).toBe("共 2 条命令");
  await toggle(first);
  expect(rows(first).map((row) => row.open)).toEqual([false, false]);
  await toggle(rows(first)[1]);
  expect(rows(first)[1].querySelector("pre")?.textContent).toBe(output);
  expect(rows(first)[1].textContent).toContain(workspacePath);
  const completedSingle = groups()[1];
  expect(completedSingle.querySelector(".file-change")?.previousElementSibling).toBe(
    rows(completedSingle)[0],
  );
  expect(completedSingle.querySelector(".file-change")?.nextElementSibling).toBe(
    rows(completedSingle)[1],
  );
  const completedRow = rows(completedSingle)[0];
  await toggle(completedSingle);
  expect(summary(completedRow).hidden).toBe(false);
  expect(completedRow.open).toBe(false);
  await toggle(completedRow);
  expect(completedRow.querySelector(".command-activity-shell-title")?.textContent).toBe("Shell");
  expect(completedRow.querySelector("code")?.textContent).toBe("$ Get-ChildItem c");
  expect(completedRow.querySelector(".command-activity-footer [data-state]")?.textContent).toBe(
    "成功",
  );
});

test("terminal motion restarts for a new command id, not streamed output", async () => {
  const first = command("a", { status: "inProgress", exitCode: null, final: false });
  const render = (items: [CommandItem, ...CommandItem[]]) =>
    act(async () => root.render(<CommandGroup items={items} turnPending />));
  const icon = () => summary(groups()[0]).querySelector('[data-activity-icon="terminal"]');
  await render([first]);
  const original = icon();
  expect(original).not.toBeNull();
  await render([{ ...first, output: "partial" }]);
  expect(icon()).toBe(original);
  const group = groups()[0];
  await render([command("a"), { ...first, itemId: "b" }]);
  expect(groups()[0]).toBe(group);
  expect(icon()).not.toBeNull();
  expect(icon()).not.toBe(original);
});

test("a running singleton reveals a controllable Shell and preserves disclosure state and focus", async () => {
  const first = command("a", {
    status: "inProgress",
    exitCode: null,
    final: false,
    output: "partial",
  });
  const render = (items: [CommandItem, ...CommandItem[]], motionBlocked = false) =>
    act(async () =>
      root.render(<CommandGroup items={items} turnPending motionBlocked={motionBlocked} />),
    );
  await render([first]);
  const group = groups()[0];
  const row = rows(group)[0];
  expect(group.open).toBe(false);
  expect(summary(group).textContent).toBe("正在运行 Get-ChildItem a");
  const title = summary(group).querySelector(".command-activity-title");
  expect(group.hasAttribute("data-activity-running")).toBe(true);
  expect(title?.textContent).toBe("正在运行 Get-ChildItem a");
  expect(title?.querySelector(".command-activity-sweep")?.textContent).toBe("正在运行");
  expect(title?.querySelector("bdi")?.textContent).toBe("Get-ChildItem a");
  expect(row.dataset.commandState).toBe("running");
  expect(summary(row).hidden).toBe(false);
  await toggle(group);
  const body = row.querySelector<HTMLElement>(".command-activity-transcript")!;
  const runningResult = row.querySelector(".command-activity-footer [data-state]");
  expect(runningResult?.textContent).toBe("执行中");
  expect(runningResult?.classList.contains("chat-sr-only")).toBe(true);
  expect(row.open).toBe(true);
  body.focus();
  expect(document.activeElement).toBe(body);
  await render([{ ...first, output: "partial + blocked output" }], true);
  expect(group.hasAttribute("data-activity-running")).toBe(false);
  expect(summary(group).textContent).toBe("正在运行 Get-ChildItem a");
  expect(summary(group).querySelector(".command-activity-sweep")).toBeNull();
  expect(runningResult?.textContent).toBe("执行中");
  expect(document.activeElement).toBe(body);
  expect(body.querySelector("pre")?.textContent).toBe("partial + blocked output");
  await render([{ ...first, output: "partial + new output" }, command("b")]);
  expect(groups()[0]).toBe(group);
  expect(rows(group)[0]).toBe(row);
  expect(summary(group).querySelector(".command-activity-title")).toBe(title);
  expect(group.hasAttribute("data-activity-running")).toBe(true);
  expect([group.open, row.open, rows(group)[1].open]).toEqual([true, true, false]);
  expect(summary(row).hidden).toBe(false);
  expect(document.activeElement).toBe(body);
  expect(body.querySelector("pre")?.textContent).toBe("partial + new output");

  // Restore the fixture to a single running command; never replace the first item's DOM.
  await render([first]);
  await toggle(row);
  expect(row.open).toBe(false);
  await render([{ ...first, output: "still running" }]);
  await toggle(group);
  await toggle(group);
  expect(row.open).toBe(false);
  await render([{ ...first, status: "completed", exitCode: 0, final: true }]);
  expect(row.open).toBe(false);
  expect(summary(group).textContent).toBe("运行了命令");
  expect(summary(group).querySelector(".command-activity-sweep")).toBeNull();
  expect(group.hasAttribute("data-activity-running")).toBe(false);
});

test("stops showing a running command when its final event leaves the result unknown", async () => {
  const item = command("a", { status: "inProgress", exitCode: null, final: false });
  const render = (final: boolean) =>
    act(async () => root.render(<CommandGroup items={[{ ...item, final }]} turnPending />));
  await render(false);
  const group = groups()[0];
  const row = rows(group)[0];
  expect(group.hasAttribute("data-activity-running")).toBe(true);
  expect(row.dataset.commandState).toBe("running");

  await render(true);
  expect(group.hasAttribute("data-activity-running")).toBe(false);
  expect(row.dataset.commandState).toBe("unknown");
  expect(summary(row).querySelector('[data-state="unknown"]')).toBeNull();
  expect(row.querySelector('.command-activity-detail [data-state="unknown"]')?.textContent).toBe(
    "结果未知",
  );
});

test("describes a read in the existing disclosure while retaining the command and focused Shell", async () => {
  const fileRead = command("read", { command: "Get-Content src/guide.md", activity: "read" });
  const running: CommandItem = {
    ...fileRead,
    status: "inProgress",
    exitCode: null,
    final: false,
  };
  await act(async () => root.render(<CommandGroup items={[running]} turnPending />));
  const [group] = groups();
  expect(summary(group).textContent).toBe("正在读取文件");
  await toggle(group);
  const [row] = rows(group);
  const shell = row.querySelector<HTMLElement>(".command-activity-transcript")!;
  expect(row.open).toBe(true);
  shell.focus();

  const completed = { ...fileRead, fileSourceLabels: ["src/guide.md"] };
  await act(async () => root.render(<CommandGroup items={[completed]} turnPending={false} />));
  expect(groups()[0]).toBe(group);
  expect(summary(group).textContent).toBe("读取了文件 src/guide.md");
  expect(summary(row).textContent).toContain("Get-Content src/guide.md");
  expect(shell.querySelector("pre")?.textContent).toBe(output);
  expect(document.activeElement).toBe(shell);
  expect(row.open).toBe(true);
});

test("a mixed run reports every actionable status and never calls a non-zero exit successful", async () => {
  const items: [CommandItem, ...CommandItem[]] = [
    command("before-a"),
    command("before-b"),
    command("nonzero", { exitCode: 7 }),
    command("declined", { status: "declined", exitCode: null }),
    command("launch", {
      status: "failed",
      exitCode: -1,
      output:
        "Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback",
    }),
    command("unfinished", { status: "inProgress", exitCode: null, final: false }),
    command("ok"),
  ];
  await act(async () => root.render(<CommandGroup items={items} turnPending />));
  expect(groups()).toHaveLength(1);
  const [group] = groups();
  expect(rows(group).map((row) => row.dataset.commandId)).toEqual([
    "before-a",
    "before-b",
    "nonzero",
    "declined",
    "launch",
    "unfinished",
    "ok",
  ]);
  const states = () =>
    [...summary(group).querySelectorAll("[data-state]")].map((node) => node.textContent);
  expect(states()).toEqual(["执行中 1"]);
  expect(summary(group).title).toBe("共 7 条命令");
  expect(summary(group).getAttribute("aria-label")).toBeNull();
  const failure = rows(group)[2];
  expect(failure.dataset.commandState).toBe("failed");
  expect(summary(failure).textContent).toBe("Get-ChildItem nonzero");
  expect(summary(failure).querySelector("[data-state]")).toBeNull();
  expect(summary(failure).querySelector(".command-activity-icon")?.outerHTML).toBe(
    summary(rows(group)[0]).querySelector(".command-activity-icon")?.outerHTML,
  );
  expect(failure.querySelector(".command-failure-exit dd")?.textContent).toBe("7");
  await act(async () => root.render(<CommandGroup items={items} turnPending={false} />));
  expect(states()).toEqual([]);
  expect(group.hasAttribute("data-activity-running")).toBe(false);
  expect(group.textContent).not.toContain("重新连接");
});

test("a single failed command exposes its Shell in one disclosure and preserves the user's toggle", async () => {
  const script = "Get-Content 文档.md";
  const first = command("one", {
    command: `pwsh.exe -Command "${script}"`,
    status: "inProgress",
    exitCode: null,
    final: false,
  });
  const render = (item: CommandItem) =>
    act(async () => root.render(<CommandGroup items={[item]} turnPending />));
  await render(first);
  const row = groups()[0];
  summary(row).focus();
  const failed = { ...first, status: "failed" as const, exitCode: 13, final: true };
  await render(failed);
  expect(groups()[0]).toBe(row);
  expect(document.activeElement).toBe(summary(row));
  expect(row.open).toBe(false);
  expect(summary(row).textContent).toBe(script);
  expect(row.querySelector("details")).toBeNull();
  await toggle(row);
  expect(row.querySelector("code")?.textContent).toBe(`$ ${script}`);
  expect(row.querySelector('[role="region"] pre')?.textContent).toBe(output);
  expect(row.querySelector(".command-failure-exit")?.textContent).toBe("退出码13");
  await render({ ...failed, exitCode: null, output: "" });
  expect(row.open).toBe(true);
  expect(row.querySelector(".command-failure-exit dd")?.textContent).toBe("未提供");
  expect(row.textContent).toContain("暂无输出");
  expect(row.querySelector("button")).toBeNull();
});

test("copy uses only the exact supplied output and reports clipboard denial without closing Shell", async () => {
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const item = command("one", { exitCode: 9, output: "\tstderr\r\n  最后一行\n" });
  await act(async () => root.render(<CommandGroup items={[item]} turnPending={false} />));
  const row = groups()[0];
  await toggle(row);
  const copy = row.querySelector<HTMLButtonElement>('button[aria-label="复制命令输出"]')!;
  const notice = row.querySelector('[role="status"]');
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(item.output);
  expect(notice?.textContent).toBe("已复制输出");
  await act(async () => copy.click());
  expect(document.querySelector(".app-notification [role=alert]")?.textContent).toContain(
    "复制失败",
  );
  expect(row.open).toBe(true);
});

test.each([true, false])(
  "a running row that fails in place retains its user-selected Shell state and focus (%s)",
  async (open) => {
    const a = command("a"),
      b = command("b", { status: "inProgress", exitCode: null, final: false }),
      c = command("c");
    const render = (middle: CommandItem) =>
      act(async () => root.render(<CommandGroup items={[a, middle, c]} turnPending />));
    await render(b);
    const group = groups()[0];
    await toggle(group);
    const [before, running, after] = rows(group);
    if (open) await toggle(running);
    const target = open ? ".command-activity-transcript" : "summary";
    const originalFocus = running.querySelector<HTMLElement>(target)!;
    originalFocus.focus();
    expect(document.activeElement).toBe(originalFocus);
    await render({ ...b, status: "failed", exitCode: 1, final: true });
    expect(groups()).toEqual([group]);
    expect(rows(group)).toEqual([before, running, after]);
    expect(group.open).toBe(true);
    expect(running.open).toBe(open);
    const currentFocus = running.querySelector(target);
    expect(currentFocus === originalFocus).toBe(!open);
    expect(document.activeElement).toBe(currentFocus);
    expect(running.querySelector(".command-failure-exit dd")?.textContent).toBe("1");
    expect(running.querySelector("pre")?.textContent).toBe(output);
  },
);

test("pending questions replace the composer in order without losing its draft or hiding turn state", async () => {
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  const form = container.querySelector("form")!;
  await act(async () => {
    editTextarea(form.querySelector("textarea")!, "检查文件。");
    form.requestSubmit();
  });
  const { requestId } = vi.mocked(submitMessage).mock.lastCall![0];
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  const emit = (event: DesktopConversationEvent["event"]) =>
    act(async () => receive({ workspacePath, requestId, event }));
  const route = { threadId: "thread", turnId: "active" };
  await emit({ ...route, type: "turn" });
  await emit({
    ...route,
    type: "commandStarted",
    itemId: "cmd",
    command: "git status",
    cwd: workspacePath,
    status: "inProgress",
    aggregatedOutput: null,
    exitCode: null,
  });
  await act(async () => editTextarea(form.querySelector("textarea")!, "下一条草稿"));
  const question = {
    ...route,
    type: "planQuestionRequested",
    itemId: "question",
    questionKey: "first",
    mode: "default",
    questions: [
      { id: "scope", header: "范围", question: "要检查哪个文件？", options: [], allowOther: true },
    ],
  } satisfies DesktopConversationEvent["event"];
  const emitQuestion = () => emit(question);
  const editor = () => container.querySelector<HTMLTextAreaElement>("form.chat-composer textarea");
  const card = () =>
    container.querySelector<HTMLFormElement>(
      ".chat > .chat-composer > .plan-questions-slot > .plan-questions",
    );
  await emitQuestion();
  expect(card()?.querySelector("h3")?.textContent).toBe("要检查哪个文件？");
  expect(editor()).toBeNull();
  expect(container.querySelector(".chat-transcript .plan-questions")).toBeNull();
  const announcements = [...container.querySelectorAll('[role="status"]')];
  const wait = announcements.find((status) => status.textContent === "等待回答问题");
  expect(wait?.parentElement?.classList.contains("chat-sr-only")).toBe(true);
  const activity = container.querySelector(".command-activity");
  expect(activity).not.toBeNull();
  expect(activity?.closest(".chat-sr-only")).toBeNull();
  const second = { ...route, itemId: "other-item", questionKey: "second" };
  await emit({
    ...question,
    ...second,
    questions: [{ ...question.questions[0], question: "还要检查什么？" }],
  });
  expect(card()?.querySelector("h3")?.textContent).toBe("要检查哪个文件？");
  const custom = card()!.querySelector("textarea")!;
  await act(async () => editTextarea(custom, "README.md"));
  const approval = { ...route, itemId: "patch", approvalKey: "confirm-patch" };
  await emit({ ...approval, type: "fileApprovalRequested", changes: [], reason: "确认修改" });
  expect(container.querySelector(".chat-composer .file-approval")).not.toBeNull();
  expect(card()?.closest("[hidden]")).not.toBeNull();
  expect(custom.matches(":disabled")).toBe(true);
  expect(editor()).toBeNull();
  await emit({ ...approval, type: "fileApprovalClosed" });
  expect(card()?.closest("[hidden]")).toBeNull();
  expect(card()?.querySelector("textarea")).toBe(custom);
  expect(custom.value).toBe("README.md");
  await act(async () => card()!.requestSubmit());
  expect(answerPlanQuestion).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    requestId,
    ...route,
    itemId: question.itemId,
    questionKey: question.questionKey,
    answers: { scope: "README.md" },
  });
  expect(editor()).toBeNull(); // Acknowledgement alone does not close the replacement.
  expect(container.querySelector(".answered-questions")).toBeNull();
  const close = {
    ...route,
    type: "planQuestionClosed" as const,
    itemId: question.itemId,
    questionKey: question.questionKey,
    answered: {
      itemId: question.itemId,
      questions: [{ question: question.questions[0].question, answer: "README.md" }],
    },
  };
  await emit({ ...close, turnId: "previous-turn" });
  expect(container.querySelector(".answered-questions")).toBeNull();
  await emit(close);
  const answered = container.querySelector<HTMLDetailsElement>(".chat-turn .answered-questions")!;
  expect(answered.open).toBe(true);
  expect(answered.querySelector("dt")?.textContent).toBe(question.questions[0].question);
  expect(answered.querySelector("dd")?.textContent).toBe("README.md");
  await toggle(answered);
  expect(answered.open).toBe(false);
  await emit(close);
  expect(answered.open).toBe(false);
  expect(summary(answered).textContent).toBe("已回答 1 个问题");
  expect(card()?.querySelector("h3")?.textContent).toBe("还要检查什么？");
  expect(card()?.querySelector("textarea")?.value).toBe("");
  await emit({ ...second, type: "planQuestionClosed" });
  expect(summary(answered).textContent).toBe("已回答 1 个问题");
  expect(card()).toBeNull();
  expect(editor()?.value).toBe("下一条草稿");
  // Streaming moves the final reply into place without reopening the disclosure.
  await emit({
    ...route,
    type: "delta",
    itemId: "final",
    phase: "final_answer",
    text: "已检查文件。",
  });
  const final = container.querySelector(".chat-turn .chat-reply")!;
  expect(answered.compareDocumentPosition(final) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(answered.open).toBe(false);
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  expect(container.querySelector(".chat-turn .answered-questions")).toBe(answered);
  expect(answered.open).toBe(false);
  await toggle(answered);
  expect(answered.open).toBe(true);
  await emitQuestion();
  expect(card()).not.toBeNull();
  await emit({ type: "error", message: "示例运行失败" });
  expect(card()).toBeNull();
  expect(editor()?.value).toBe("下一条草稿");
  const error = [...container.querySelectorAll("[role=alert]")].find((alert) =>
    alert.textContent?.includes("示例运行失败"),
  );
  expect(error).toBeDefined();
  expect(error?.closest(".chat-sr-only")).toBeNull();
});

test("reopened turns place the plain-text answer disclosure between commentary and final reply", async () => {
  const answer = `第一行\n<img src=x onerror=alert(1)>\n${"LongWord".repeat(40)}`;
  const item = {
    itemId: "same-item-id",
    questions: [
      { question: "第一行\n第二行？", answer },
      { question: "保留版本吗？", answer: "是" },
    ],
  };
  const restored: Pick<RestoredTurn, "threadId" | "status" | "events"> = {
    threadId: "history",
    status: "completed",
    events: [],
  };
  vi.mocked(getConversationHistory).mockResolvedValue([
    {
      ...restored,
      turnId: "old",
      prompt: "旧消息",
      answeredQuestions: [item, item],
      events: [
        {
          type: "message",
          threadId: "history",
          turnId: "old",
          itemId: "comment",
          phase: "commentary",
          text: "我会先确认范围。",
        },
        {
          type: "message",
          threadId: "history",
          turnId: "old",
          itemId: "final",
          phase: "final_answer",
          text: "文件已整理。",
        },
      ],
    },
    {
      ...restored,
      turnId: "new",
      prompt: "新消息",
      events: [
        {
          type: "message",
          threadId: "history",
          turnId: "new",
          itemId: "legacy",
          text: "旧版无阶段标记的最终回复。",
        },
      ],
      answeredQuestions: [
        { itemId: item.itemId, questions: [{ question: "其他？", answer: "否" }] },
      ],
    },
    { ...restored, turnId: "no-answer", prompt: "未回答" },
  ]);
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  await act(async () => container.querySelector<HTMLButtonElement>(".transcript-older")!.click());
  const [old, newer, unanswered] = [...container.querySelectorAll(".chat-turn")];
  const disclosure = old.querySelector<HTMLDetailsElement>(".answered-questions")!;
  expect(disclosure.open).toBe(true);
  const [commentary, final] = [...old.querySelectorAll(".chat-reply")];
  expect(commentary.textContent).toContain("我会先确认范围。");
  expect(
    commentary.compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(final.textContent).toContain("文件已整理。");
  expect(disclosure.compareDocumentPosition(final) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(old.querySelectorAll(".chat-prompt")).toHaveLength(1);
  expect(disclosure.closest(".chat-user-message, .chat-prompt")).toBeNull();
  expect(disclosure.querySelector("button, [role='log']")).toBeNull();
  expect(summary(disclosure).textContent).toBe("已回答 2 个问题");
  expect(disclosure.querySelector("dt")?.textContent).toBe("第一行\n第二行？");
  expect(disclosure.querySelector("dd")?.textContent).toBe(answer);
  expect(disclosure.querySelector("img")).toBeNull();
  const legacyDisclosure = newer.querySelector(".answered-questions")!;
  expect(legacyDisclosure.querySelector("summary")?.textContent).toBe("已回答 1 个问题");
  expect(
    legacyDisclosure.compareDocumentPosition(newer.querySelector(".chat-reply")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(unanswered.querySelector(".answered-questions")).toBeNull();
});
