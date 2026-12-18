// @vitest-environment jsdom
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "@renderer/features/composer/components/Composer";
import { ComposerSettings } from "@renderer/features/settings/components/composer/ComposerSettings";
const send = vi.fn(),
  queue = vi.fn(),
  stop = vi.fn(),
  changePermission = vi.fn();
let host: HTMLDivElement, root: Root;
function App({
  initial,
  pending = false,
  disabled = false,
}: {
  initial: string;
  pending?: boolean;
  disabled?: boolean;
}) {
  const [draft, edit] = useState(initial);
  return (
    <>
      <ComposerSettings />
      <Composer
        workspacePath="fixture"
        pending={pending}
        disabled={disabled}
        stopping={false}
        draft={draft}
        onEdit={edit}
        onSend={send}
        onStop={pending ? stop : undefined}
        permissions={{
          mode: "read-only",
          availability: { status: "ready", modes: ["full-access"] },
          disabled: pending,
          onChange: changePermission,
        }}
        onQueue={queue}
      />
    </>
  );
}
beforeEach(() => {
  localStorage.clear();
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
});
async function render(initial: string, pending = false, disabled = false) {
  await act(async () => root.render(<App {...{ initial, pending, disabled }} />));
  return host.querySelector("textarea")!;
}
async function key(input: HTMLTextAreaElement, key: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    input.dispatchEvent(e);
  });
  return e.defaultPrevented;
}
async function toggle(title: string) {
  const row = [...host.querySelectorAll("label")].find((x) => x.textContent.includes(title))!;
  await act(async () => row.querySelector("input")!.click());
}
test("opt-in formatting preserves a backward UTF-16 selection, collapsed caret, and updates both stored preference and mounted editor", async () => {
  const input = await render("a🐱文b");
  input.focus();
  input.setSelectionRange(1, 4, "backward");
  expect(await key(input, "b", { ctrlKey: true })).toBe(false);
  await toggle("Markdown 格式快捷键");
  expect(localStorage.getItem("codexBun.composer.markdownShortcuts")).toBe("on");
  input.focus();
  await key(input, "b", { ctrlKey: true });
  expect(input.value).toBe("a**🐱文**b");
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    3,
    6,
    "backward",
  ]);
  input.setSelectionRange(0, 0);
  await key(input, "i", { ctrlKey: true });
  expect(input.value.startsWith("__")).toBe(true);
  expect(input.selectionStart).toBe(1);
  await toggle("Markdown 格式快捷键");
  expect(await key(input, "i", { ctrlKey: true })).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
test.each([
  ["  9) item", "  9) item\n  10) "],
  ["- [x] 完成", "- [x] 完成\n- [ ] "],
  ["```ts", "```ts\n\n```"],
])("Shift+Enter helps at the end of %s without queueing", async (initial, expected) => {
  localStorage.setItem("codexBun.composer.submitKey", "ctrl-enter");
  const input = await render(initial, true);
  await toggle("Markdown 换行辅助");
  input.focus();
  input.setSelectionRange(initial.length, initial.length);
  expect(await key(input, "Enter", { shiftKey: true })).toBe(true);
  expect(input.value).toBe(expected);
  expect(input.selectionStart).toBe(initial === "```ts" ? 6 : expected.length);
  expect(await key(input, "Enter")).toBe(false);
  expect(queue).not.toHaveBeenCalled();
  await key(input, "Enter", { ctrlKey: true });
  expect(queue).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});
test.each(["```\n- literal", "- ", "```ts\n\n```"])(
  "leaves native newline intact inside code, empty items, or existing fenced blocks",
  async (initial) => {
    const input = await render(initial);
    await toggle("Markdown 换行辅助");
    input.focus();
    const p = initial.startsWith("```ts") ? 5 : initial.length;
    input.setSelectionRange(p, p);
    expect(await key(input, "Enter", { shiftKey: true })).toBe(false);
    expect(input.value).toBe(initial);
  },
);
test("composition, selection replacement, repeat, modified keys and disabled input never leak an edit into send", async () => {
  const input = await render("- 中文");
  await toggle("Markdown 换行辅助");
  await toggle("Markdown 格式快捷键");
  input.focus();
  input.setSelectionRange(2, 4);
  expect(await key(input, "Enter", { shiftKey: true })).toBe(false);
  await act(async () =>
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  expect(await key(input, "Enter")).toBe(false);
  expect(await key(input, "b", { ctrlKey: true })).toBe(false);
  await act(async () =>
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  expect(await key(input, "b", { ctrlKey: true, keyCode: 229 })).toBe(false);
  expect(await key(input, "i", { ctrlKey: true, altKey: true })).toBe(false);
  expect(await key(input, "b", { ctrlKey: true, repeat: true })).toBe(true);
  await key(input, "Enter", { repeat: true });
  expect(input.value).toBe("- 中文");
  const disabled = await render("- 中文", false, true);
  expect(await key(disabled, "i", { ctrlKey: true })).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
test("opt-in toolbar shortcuts only focus enabled controls of the active editor", async () => {
  const input = await render("draft");
  input.focus();
  const alt = { altKey: true };
  expect(await key(input, "1", alt)).toBe(false);
  await toggle("输入框控件快捷键");
  for (const [digit, selector] of [
    ["1", ".composer-model-trigger"],
    ["2", ".composer-permission-trigger"],
  ]) {
    input.focus();
    expect(await key(input, digit, alt)).toBe(true);
    expect(document.activeElement).toBe(host.querySelector(selector));
  }
  input.focus();
  for (const guard of [
    { repeat: true },
    { keyCode: 229 },
    { ctrlKey: true },
    { shiftKey: true },
    { location: 3 },
  ])
    expect(await key(input, "2", { ...alt, ...guard })).toBe(false);
  expect(await key(input, "3", alt)).toBe(false);
  expect(input.value).toBe("draft");
  await render("draft", true);
  for (const digit of ["1", "2", "3"]) expect(await key(input, digit, alt)).toBe(false);
  expect(changePermission).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
});
test("stop shortcut focuses the visible stop button without interrupting", async () => {
  const input = await render("", true);
  await toggle("输入框控件快捷键");
  input.focus();
  expect(await key(input, "3", { altKey: true })).toBe(true);
  expect(document.activeElement).toBe(host.querySelector(".composer-action.is-stop"));
  expect(stop).not.toHaveBeenCalled();
});
