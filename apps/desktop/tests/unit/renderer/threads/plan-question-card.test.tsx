// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { PlanQuestionCard } from "@renderer/features/threads/components/approvals/PlanQuestionCard";
import type { PlanQuestionEvent } from "@shared/conversation/conversation";

const request: Extract<PlanQuestionEvent, { type: "planQuestionRequested" }> = {
  type: "planQuestionRequested",
  threadId: "thread",
  turnId: "turn",
  itemId: "item",
  questionKey: "opaque",
  mode: "plan",
  questions: [
    {
      id: "q",
      header: "Choose scope",
      question: "What scope?",
      options: [{ label: "Whole project", description: "Use the workspace" }],
      allowOther: true,
    },
  ],
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
});
const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const custom = () => host.querySelector<HTMLTextAreaElement>("textarea");
const radio = (value: string) =>
  host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
const click = (control: HTMLElement) => act(async () => control.click());
const enterText = (text: string) =>
  act(async () => {
    const input = custom()!;
    editTextarea(input, text);
  });

test("one planned question shows custom input alongside options and keeps a draft when switching", async () => {
  const onAnswer = vi.fn(async () => {});
  await act(async () =>
    root.render(<PlanQuestionCard request={request} disabled={false} onAnswer={onAnswer} />),
  );
  const form = host.querySelector("form")!;
  expect(host.querySelector("h3")?.textContent).toBe("What scope?");
  expect(host.querySelector(".plan-questions-kicker")?.textContent).toContain(
    "计划 · Choose scope",
  );
  expect(host.querySelector(".plan-questions-pagination")).toBeNull();
  expect(host.querySelector<HTMLSpanElement>(".plan-questions-option small")?.hidden).toBe(false);
  expect(custom()?.placeholder).toBe("输入你的回答");
  expect(host.textContent).not.toMatch(/请勿输入密码|按 Enter|按 Shift\+Enter/u);
  expect(submit().textContent).toBe("提交");
  expect(submit().disabled).toBe(true);
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(onAnswer).not.toHaveBeenCalled();
  const standard = radio("0");
  const row = standard.closest("label")!;
  expect(row.querySelector("small")?.textContent).toBe("Use the workspace");
  expect(row.querySelector(".plan-questions-number")?.textContent).toBe("1.");
  expect(document.getElementById(standard.getAttribute("aria-labelledby")!)?.textContent).toBe(
    "Whole project",
  );
  await click(row);
  expect(standard.checked).toBe(true);
  expect(row.querySelector(".plan-questions-check")).not.toBeNull();
  expect(custom()?.getAttribute("aria-label")).toBe("自定义回答");
  expect(custom()?.placeholder).toBe("输入你的回答");
  await enterText("  ");
  expect(standard.checked).toBe(false);
  expect(submit().disabled).toBe(true);
  expect(onAnswer).not.toHaveBeenCalled();
  await enterText("Only the fixture");
  await click(standard);
  expect(standard.checked).toBe(true);
  expect(custom()?.value).toBe("Only the fixture");
  await act(async () => custom()!.focus());
  expect(standard.checked).toBe(true);
  await enterText("Only the fixture files");
  expect(standard.checked).toBe(false);
  await click(submit());
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ q: "Only the fixture files" });
  expect(submit().disabled).toBe(true);
});

test("shows the model's hint without filling in an answer or enabling submit", async () => {
  const onAnswer = vi.fn(async () => {});
  const hinted = {
    ...request,
    questions: [{ ...request.questions[0]!, placeholder: "例如：只看工作区的测试报告" }],
  };
  await act(async () =>
    root.render(<PlanQuestionCard request={hinted} disabled={false} onAnswer={onAnswer} />),
  );
  expect(custom()?.placeholder).toBe(hinted.questions[0]!.placeholder);
  expect(custom()?.value).toBe("");
  expect(submit().disabled).toBe(true);
  expect(onAnswer).not.toHaveBeenCalled();
});

async function pressEnter(init?: KeyboardEventInit & { keyCode?: number }) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  if (init?.keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: init.keyCode });
  await act(async () => custom()!.dispatchEvent(event));
  return event.defaultPrevented;
}

test("Enter advances and submits multiline drafts, while Shift+Enter and IME keep editing", async () => {
  const onAnswer = vi.fn(async () => {});
  const ordinary = {
    ...request,
    mode: "default" as const,
    questions: [
      ...request.questions,
      { id: "details", header: "Details", question: "Any details?", options: [], allowOther: true },
    ],
  };
  await act(async () =>
    root.render(<PlanQuestionCard request={ordinary} disabled={false} onAnswer={onAnswer} />),
  );
  const previous = () => host.querySelector<HTMLButtonElement>('[aria-label="上一题"]')!;
  const forward = () => host.querySelector<HTMLButtonElement>('[aria-label="转到下一题"]')!;
  const progress = () => host.querySelector("h3")?.getAttribute("aria-label");
  expect(progress()).toBe("第 1 题，共 2 题。What scope?");
  expect(host.textContent).not.toContain("Any details?");
  expect(host.textContent).not.toContain("计划");
  expect(previous().disabled).toBe(true);
  expect(forward().disabled).toBe(true);
  expect(submit().textContent).toBe("下一题");
  expect(await pressEnter()).toBe(true);
  expect(progress()).toBe("第 1 题，共 2 题。What scope?");
  await enterText("Both files");
  await act(async () => custom()!.focus());
  expect(document.activeElement).toBe(custom());
  expect(await pressEnter({ shiftKey: true })).toBe(false);
  expect(await pressEnter({ isComposing: true })).toBe(false);
  expect(await pressEnter({ keyCode: 229 })).toBe(false);
  expect(progress()).toBe("第 1 题，共 2 题。What scope?");
  // jsdom does not perform the native insertion on Shift+Enter; the browser fixture exercises it.
  await enterText("Both files\nKeep the links");
  expect(await pressEnter()).toBe(true);
  expect(progress()).toBe("第 2 题，共 2 题。Any details?");
  expect(host.textContent).not.toMatch(/\b[12] \/ 2\b/u);
  expect(document.activeElement?.textContent).toBe("Any details?");
  expect(host.textContent).not.toContain("What scope?");
  expect(custom()?.required).toBe(true);
  expect(submit().disabled).toBe(true);
  expect(onAnswer).not.toHaveBeenCalled();
  await enterText("Preserve line endings\nKeep the dates");
  await click(previous());
  expect(custom()?.value).toBe("Both files\nKeep the links");
  expect(radio("0").checked).toBe(false);
  await click(forward());
  expect(custom()?.value).toBe("Preserve line endings\nKeep the dates");
  expect(await pressEnter({ isComposing: true })).toBe(false);
  expect(onAnswer).not.toHaveBeenCalled();
  expect(await pressEnter()).toBe(true);
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
    q: "Both files\nKeep the links",
    details: "Preserve line endings\nKeep the dates",
  });
});

test("clarify keeps multiple checked options and custom text when revisiting a skipped question", async () => {
  const onAnswer = vi.fn(async () => {});
  const clarify = {
    ...request,
    mode: "default" as const,
    questions: [
      {
        ...request.questions[0],
        options: [...request.questions[0].options, { label: "Current folder", description: "" }],
        multiSelect: true as const,
        allowSkip: true as const,
        placeholder: "Enter another folder",
      },
      {
        id: "details",
        header: "Details",
        question: "Any details?",
        options: [],
        allowOther: true,
        allowSkip: true as const,
      },
    ],
  };
  await act(async () =>
    root.render(<PlanQuestionCard request={clarify} disabled={false} onAnswer={onAnswer} />),
  );
  const checkbox = (index: number) =>
    host.querySelector<HTMLInputElement>(`input[type="checkbox"][value="${index}"]`)!;
  const back = () => host.querySelector<HTMLButtonElement>('[aria-label="上一题"]')!;
  const skip = () => host.querySelector<HTMLButtonElement>(".plan-questions-skip")!;
  expect(
    host.querySelector(
      ".plan-questions-kicker, .plan-questions-number, .plan-questions-custom label",
    ),
  ).toBeNull();
  const descriptionId = checkbox(0).getAttribute("aria-describedby");
  expect(descriptionId).toBeTruthy();
  const description = document.getElementById(descriptionId!);
  expect(description?.hidden).toBe(true);
  expect(description?.textContent).toBe("Use the workspace");
  expect(custom()?.placeholder).toBe("Enter another folder");
  expect(submit().disabled).toBe(true);
  await click(checkbox(0));
  await click(checkbox(1));
  await enterText("Other folder");
  await click(submit());
  expect(submit().disabled).toBe(true);
  await click(skip());
  expect(skip().textContent).toBe("取消跳过");
  expect(submit().disabled).toBe(false);
  expect(onAnswer).not.toHaveBeenCalled();
  await click(back());
  expect(checkbox(0).checked && checkbox(1).checked).toBe(true);
  expect(custom()?.value).toBe("Other folder");
  await click(checkbox(1));
  await click(submit());
  await click(skip());
  expect(submit().disabled).toBe(true);
  await click(skip());
  await click(submit());
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
    q: ["Whole project", "Other folder"],
    details: null,
  });
});

test("an unavailable card cannot send and a rejected submission keeps the answer retryable", async () => {
  const onAnswer = vi.fn(async () => {}).mockRejectedValueOnce(new Error("closed"));
  const render = (disabled: boolean) =>
    act(async () =>
      root.render(<PlanQuestionCard request={request} disabled={disabled} onAnswer={onAnswer} />),
    );
  await render(true);
  expect(radio("0").matches(":disabled")).toBe(true);
  expect(submit().disabled).toBe(true);
  await render(false);
  await click(radio("0"));
  await click(submit());
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "未能提交答案",
  );
  expect(radio("0").checked).toBe(true);
  expect(submit().disabled).toBe(false);
  await click(submit());
  expect(onAnswer).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
