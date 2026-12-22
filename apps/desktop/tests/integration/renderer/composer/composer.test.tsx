// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "@renderer/features/composer/components/Composer";
import * as composerModels from "@renderer/features/composer/hooks/useComposerModels";
import { useComposerRunningSubmitPreference } from "@renderer/features/settings/preferences/composerSubmitPreference";

type Props = ComponentProps<typeof Composer>;
const runningIntentKey = "codexBun.composer.runningSubmitIntent";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.removeItem(runningIntentKey);
  ({ container, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, container);
  localStorage.removeItem(runningIntentKey);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(overrides: Partial<Props> = {}) {
  const props = {
    workspacePath: "project",
    draft: "第一行\n第二行",
    pending: false,
    disabled: false,
    stopping: false,
    onEdit: vi.fn(),
    onSend: vi.fn(),
    ...overrides,
  };
  await act(async () => root.render(<Composer {...props} />));
  const input = container.querySelector("textarea");
  if (!input) throw new Error("Composer did not render a textarea");
  return { input, ...props };
}

function primaryAction() {
  const actions = container.querySelectorAll<HTMLButtonElement>(
    "form button.composer-action:not(.composer-add)",
  );
  expect(actions).toHaveLength(1);
  return actions[0]!;
}

async function enter(input: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => {
    input.dispatchEvent(event);
  });
  return event;
}

test("preserves the multiline draft and only submits on plain Enter", async () => {
  const { input, draft, onSend } = await render();
  expect(input.value).toBe(draft);
  expect(
    container.querySelector('[aria-label="展开输入框"], [aria-label="收起输入框"]'),
  ).toBeNull();

  for (const [key, init] of [
    ["Shift+Enter", { shiftKey: true }],
    ["IME composition", { isComposing: true }],
    ["legacy IME key code", { keyCode: 229 }],
  ] as const) {
    expect((await enter(input, init)).defaultPrevented, key).toBe(false);
    expect(onSend, key).not.toHaveBeenCalled();
  }
  expect((await enter(input)).defaultPrevented).toBe(true);
  expect(onSend).toHaveBeenCalledOnce();
  expect((await enter(input, { repeat: true })).defaultPrevented).toBe(true);
  expect(onSend).toHaveBeenCalledOnce();
});

test("configurable main-chat send key preserves newline, composition and submission guards", async () => {
  const key = "codexBun.composer.submitKey";
  localStorage.setItem(key, "ctrl-enter");
  try {
    const { input, onSend } = await render();
    const hint = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(hint?.textContent).toContain("Ctrl+Enter");
    for (const inputEvent of [
      {},
      { ctrlKey: true, shiftKey: true },
      { ctrlKey: true, altKey: true },
      { ctrlKey: true, isComposing: true },
    ]) {
      expect((await enter(input, inputEvent)).defaultPrevented).toBe(false);
    }
    expect(onSend).not.toHaveBeenCalled();
    expect((await enter(input, { ctrlKey: true })).defaultPrevented).toBe(true);
    expect((await enter(input, { ctrlKey: true, repeat: true })).defaultPrevented).toBe(true);
    expect(onSend).toHaveBeenCalledTimes(1);
    await render({ onSend, pending: true });
    await enter(input, { ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);
  } finally {
    localStorage.removeItem(key);
  }
});

test.each([
  ["pending without a stop target", { pending: true }],
  ["stopping", { stopping: true }],
  ["disabled", { disabled: true }],
  ["empty draft", { draft: "" }],
  ["blank draft", { draft: "  \n " }],
] as const)("%s cannot send", async (_, overrides) => {
  const { input, onSend } = await render(overrides);
  await enter(input);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>("form button.composer-action:not(.composer-add)")
      ?.click(),
  );
  expect(onSend).not.toHaveBeenCalled();
});

test("an empty running composer stops only on primary click and cannot stop again while stopping", async () => {
  const onStop = vi.fn();
  const onSend = vi.fn();
  const pending = { draft: "", pending: true, onStop, onSend };
  const { input } = await render(pending);
  const action = primaryAction();
  expect(action.type).toBe("button");
  expect(action.disabled).toBe(false);
  expect(action.getAttribute("aria-label") ?? action.textContent.trim()).toBe("停止回复");

  await enter(input);
  expect(onStop).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => action.click());
  expect(onStop).toHaveBeenCalledTimes(1);

  const stopping = await render({ ...pending, stopping: true });
  await enter(stopping.input);
  await act(async () => primaryAction().click());
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
});

test("a running composer with no stored preference steers once through its sole primary submit", async () => {
  const draft = "继续检查这段代码";
  const onSend = vi.fn();
  const onQueue = vi.fn();
  const onStop = vi.fn();
  await render({ draft, onSend });
  const onSteer = vi.fn();
  await render({ draft, pending: true, onStop, onSend, onQueue, onSteer });

  const action = primaryAction();
  const form = action.form;
  if (!form) throw new Error("Composer primary action is not bound to a form");
  const buttons = Array.from(form.elements).filter(
    (control) => control instanceof HTMLButtonElement,
  );
  expect(buttons.filter((button) => button.type === "submit" && !button.disabled)).toEqual([
    action,
  ]);
  expect(
    buttons.filter((button) => /排队|队列|引导|转向|插话/.test(button.textContent ?? "")),
  ).toEqual([]);
  expect(onQueue).not.toHaveBeenCalled();

  await act(async () => action.click());
  expect(onSteer).toHaveBeenCalledTimes(1);
  expect(onQueue).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});

test("a typed draft cannot queue or stop while the bound reply is stopping", async () => {
  const onQueue = vi.fn();
  const onStop = vi.fn();
  const { input } = await render({
    draft: "继续检查这段代码",
    pending: true,
    stopping: true,
    onQueue,
    onStop,
  });

  await enter(input);
  await act(async () => primaryAction().click());
  expect(onQueue).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});

function mockPicker(resolvingDefault = false) {
  const useComposerModels = composerModels.useComposerModels;
  const options = { model: "test-model" } as NonNullable<
    ReturnType<typeof useComposerModels>["options"]
  >;
  vi.spyOn(composerModels, "useComposerModels").mockImplementation(function useTestPicker(...args) {
    return { ...useComposerModels(...args), options, resolvingDefault };
  });
  return options;
}

// The draft and stop tests above do not exercise persisted routing or continuation.
test("the running-submit preference rejects malformed values and persists valid choices", async () => {
  function PreferenceProbe() {
    const { intent, choose } = useComposerRunningSubmitPreference();
    return (
      <>
        <output>{intent}</output>
        {["steer", "queue", "invalid"].map((value) => (
          <button key={value} type="button" value={value} onClick={() => choose(value)}>
            {value}
          </button>
        ))}
      </>
    );
  }

  localStorage.setItem(runningIntentKey, "invalid");
  await act(async () => root.render(<PreferenceProbe />));
  const output = container.querySelector("output");
  expect(output?.textContent).toBe("steer");
  for (const [choice, expected] of [
    ["steer", "steer"],
    ["invalid", "steer"],
    ["queue", "queue"],
  ]) {
    const button = container.querySelector<HTMLButtonElement>(`button[value="${choice}"]`)!;
    await act(async () => button.click());
    expect(output?.textContent).toBe(expected);
    expect(localStorage.getItem(runningIntentKey)).toBe(expected);
  }
});

test("steer preference applies to click and Enter, falling back to queue when unavailable", async () => {
  localStorage.setItem(runningIntentKey, "steer");
  const options = mockPicker();
  const onQueue = vi.fn();
  const onSteer = vi.fn();
  const onSend = vi.fn();
  const bound = { pending: true, onStop: vi.fn(), onQueue, onSend };
  const steer = await render({ ...bound, onSteer });
  expect(primaryAction().getAttribute("aria-label")).toBe("引导当前回复");
  await act(async () => primaryAction().click());
  await enter(steer.input);
  expect(onSteer.mock.calls).toEqual([
    [[], undefined],
    [[], undefined],
  ]);
  expect(onQueue).not.toHaveBeenCalled();

  const fallback = await render(bound);
  expect(primaryAction().getAttribute("aria-label")).toBe("排队发送");
  await act(async () => primaryAction().click());
  await enter(fallback.input);
  expect(onQueue.mock.calls).toEqual([
    [[], options],
    [[], options],
  ]);
  expect(onSteer).toHaveBeenCalledTimes(2);
  expect(onSend).not.toHaveBeenCalled();
  expect(localStorage.getItem(runningIntentKey)).toBe("steer");
});

test.each([
  ["queue", "排队发送", "引导当前回复"],
  ["steer", "引导当前回复", "排队发送"],
] as const)(
  "%s offers only the opposite intent as a one-time override",
  async (intent, primary, override) => {
    localStorage.setItem(runningIntentKey, intent);
    const options = mockPicker();
    const onQueue = vi.fn();
    const onSteer = vi.fn();
    const { input } = await render({ pending: true, onStop: vi.fn(), onQueue, onSteer });
    const add = container.querySelector<HTMLButtonElement>('button[aria-label="添加文件等内容"]')!;
    await act(async () => add.click());
    const contents = container.querySelector('[role="dialog"][aria-label="添加到消息"]')!;
    expect(contents.textContent).toContain("文件和文件夹");
    expect(contents.textContent).not.toMatch(/引导当前回复|排队发送|停止回复/);
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSteer).not.toHaveBeenCalled();
    expect(container.querySelector(".composer-more")).toBeNull();
    await act(async () => {
      add.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(add.getAttribute("aria-expanded")).toBe("false");
    const dialog = container.querySelector('[role="dialog"][aria-label="更多操作"]')!;
    const rows = Array.from(dialog.querySelectorAll("button"));
    expect(rows.some((row) => row.textContent?.trim() === primary)).toBe(false);
    const opposite = rows.find((row) => row.textContent?.trim() === override)!;
    await act(async () => opposite.click());
    expect(container.querySelector('[role="dialog"][aria-label="更多操作"]')).toBeNull();

    const primarySubmit = intent === "queue" ? onQueue : onSteer;
    const overrideSubmit = intent === "queue" ? onSteer : onQueue;
    expect(overrideSubmit.mock.calls).toEqual([[[], intent === "queue" ? undefined : options]]);
    expect(primarySubmit).not.toHaveBeenCalled();
    await enter(input);
    expect(primarySubmit.mock.calls).toEqual([[[], intent === "queue" ? options : undefined]]);
    expect(overrideSubmit).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(runningIntentKey)).toBe(intent);
  },
);

test("an initially empty interrupted composer continues only from the triangle button", async () => {
  const options = mockPicker();
  const onContinue = vi.fn();
  const { input, onSend } = await render({ draft: "", interrupted: true, onContinue });
  const action = primaryAction();
  expect(action.type).toBe("button");
  expect(action.disabled).toBe(false);
  expect(action.getAttribute("aria-label")).toBe("继续回复");
  await enter(input);
  await act(async () => {
    action.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(onContinue).not.toHaveBeenCalled();
  await act(async () => action.click());
  expect(onContinue.mock.calls).toEqual([[options]]);
  expect(onSend).not.toHaveBeenCalled();
});

test("an ordinary draft takes precedence over continuation on click and Enter", async () => {
  const onContinue = vi.fn();
  const { input, onSend } = await render({ interrupted: true, onContinue });
  expect(primaryAction().type).toBe("submit");
  await act(async () => primaryAction().click());
  await enter(input);
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(onContinue).not.toHaveBeenCalled();
});

test.each([
  ["disabled", { disabled: true }],
  ["submission pending", { submissionPending: true }],
  ["waiting for a turn", { pending: true }],
  ["stopping", { stopping: true }],
  ["unconfirmed chat", { newChat: null }],
  ["not interrupted", { interrupted: false }],
  ["no continuation handler", { onContinue: undefined }],
] as const)("an empty composer cannot continue when %s", async (_, overrides) => {
  const onContinue = vi.fn();
  const { input, onSend } = await render({
    draft: "",
    interrupted: true,
    onContinue,
    ...overrides,
  });
  expect(primaryAction().disabled).toBe(true);
  await enter(input);
  await act(async () => primaryAction().click());
  expect(onContinue).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});

test("continuation is unavailable while picker defaults are resolving", async () => {
  mockPicker(true);
  const onContinue = vi.fn();
  const { input, onSend } = await render({ draft: "", interrupted: true, onContinue });
  expect(primaryAction().disabled).toBe(true);
  await enter(input);
  await act(async () => primaryAction().click());
  expect(onContinue).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});

test("a reserved /mcp command never falls through to steering, queue or send when blocked", async () => {
  const onMcp = vi.fn(),
    onQueue = vi.fn(),
    onSteer = vi.fn();
  const { input, onSend } = await render({
    draft: "/mcp",
    pending: true,
    onStop: vi.fn(),
    onMcp,
    onSteer,
    onQueue,
  });
  expect(primaryAction().disabled).toBe(true);
  await enter(input);
  expect(onMcp).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  expect(onSteer).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
  await render({
    draft: "/mcp",
    onMcp,
    resourceReferences: [{ handle: "ref", kind: "apps", name: "app" }],
  });
  expect(primaryAction().disabled).toBe(true);
  expect(input.value).toBe("\u2003\u2060\u2004\u2060App/mcp");
});

test("appends an editable selection after an existing draft without sending", async () => {
  const quoteRef = { current: null } as { current: ((quote: string) => void) | null };
  const { input, onEdit, onSend } = await render({ quoteRef });
  await act(async () => quoteRef.current?.("> @Computer\n> /review\n\n"));
  expect(onEdit).toHaveBeenCalledExactlyOnceWith("第一行\n第二行\n> @Computer\n> /review\n\n");
  expect(document.activeElement).toBe(input);
  expect(onSend).not.toHaveBeenCalled();
});

test("message drops append a quote once and ordinary text stays native", async () => {
  const { input: field, onEdit, onSend } = await render({});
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
  expect(onEdit).toHaveBeenCalledExactlyOnceWith("第一行\n第二行\n> one\n> two\n\n");
  expect(onSend).not.toHaveBeenCalled();
});
