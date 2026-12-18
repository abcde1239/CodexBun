// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  dispatchWindowShortcut,
  type WindowCommands,
} from "@renderer/features/app/utils/windowCommands";
import {
  ShortcutSettings,
  WindowShortcutSettings,
} from "@renderer/features/settings/components/general/WindowShortcutSettings";
import { useWindowShortcutPreference } from "@renderer/features/settings/preferences/windowShortcutPreference";

const storageKey = "codexBun.window.shortcuts.v1";
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Fixture({ commands = {} }: { commands?: WindowCommands }) {
  const preference = useWindowShortcutPreference();
  useEffect(() => {
    const dispatch = (event: KeyboardEvent) =>
      dispatchWindowShortcut(event, commands, preference.bindings);
    window.addEventListener("keydown", dispatch);
    return () => window.removeEventListener("keydown", dispatch);
  }, [commands, preference.bindings]);
  return (
    <main>
      <button id="workbench" type="button">
        Work area
      </button>
      <textarea aria-label="Composer" />
      <div contentEditable>
        <span id="inner-editor">text</span>
      </div>
      <WindowShortcutSettings preference={preference} />
    </main>
  );
}

const show = (commands?: WindowCommands) =>
  act(async () => root.render(<Fixture commands={commands} />));
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const change = (label: string) => button(`更改「${label}」的快捷键`);
const reset = (label: string) => button(`恢复「${label}」的默认快捷键`);
const message = () => container.querySelector('[role="status"]')!.textContent;
const workbench = () => container.querySelector<HTMLButtonElement>("#workbench")!;
const click = (target: HTMLButtonElement) =>
  act(async () => {
    target.focus();
    target.click();
  });

function stroke(init: KeyboardEventInit) {
  return new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, ...init });
}
const custom = (extra?: KeyboardEventInit) => ({
  key: "!",
  code: "Digit1",
  ctrlKey: true,
  shiftKey: true,
  ...extra,
});
async function send(target: Element, init: KeyboardEventInit) {
  const event = stroke(init);
  await act(async () => target.dispatchEvent(event));
  return event.defaultPrevented;
}

test("recording updates the single dispatcher, survives remount, and resets independently", async () => {
  const newChat = vi.fn();
  const openFolder = vi.fn();
  const commands = { newChat: { run: newChat }, openFolder: { run: openFolder } };
  await show(commands);
  const changeNew = change("新建聊天");
  expect(reset("新建聊天").disabled).toBe(true);
  await click(changeNew);
  expect(await send(changeNew, custom())).toBe(true);
  expect(changeNew.getAttribute("aria-pressed")).toBe("false");
  expect(changeNew.parentElement!.querySelector("kbd")!.textContent).toBe("Ctrl+Shift+1");
  expect(newChat).not.toHaveBeenCalled();

  await act(async () => root.unmount());
  root = createRoot(container);
  await show(commands);
  workbench().focus();
  expect(await send(workbench(), { key: "n", ctrlKey: true })).toBe(false);
  expect(await send(workbench(), custom())).toBe(true);
  expect(newChat).toHaveBeenCalledOnce();
  expect(await send(workbench(), { key: "o", ctrlKey: true })).toBe(true);
  expect(openFolder).toHaveBeenCalledOnce();

  await click(reset("新建聊天"));
  expect(document.activeElement).toBe(change("新建聊天"));
  expect(await send(workbench(), custom())).toBe(false);
  expect(await send(workbench(), { key: "n", ctrlKey: true })).toBe(true);
  expect(newChat).toHaveBeenCalledTimes(2);
});

test("collisions and other commands' reserved defaults do not change active bindings", async () => {
  await show();
  const changeHelp = change("快捷键");
  const changeNew = change("新建聊天");
  expect(changeHelp.parentElement!.textContent).toContain("未设置");
  await click(changeHelp);
  await send(changeHelp, custom());
  await click(changeNew);
  await send(changeNew, custom());
  expect(message()).toContain("快捷键」");
  expect(changeNew.getAttribute("aria-pressed")).toBe("true");
  expect(changeNew.parentElement!.querySelector("kbd")!.textContent).toBe("Ctrl+N");
  await send(changeNew, { key: "o", ctrlKey: true });
  expect(message()).toContain("未开放自定义");
  expect(await send(changeNew, { key: "Escape" })).toBe(true);
  expect(changeNew.getAttribute("aria-pressed")).toBe("false");
  await click(reset("快捷键"));
  expect(changeHelp.parentElement!.querySelector("kbd")).toBeNull();
});

test("capture keeps Tab, reverse Tab, editing keys, AltGr and IME native and cancels on blur", async () => {
  await show();
  const changeNew = change("新建聊天");
  await click(changeNew);
  for (const event of [
    { key: "Tab" },
    { key: "Tab", shiftKey: true },
    { key: "Enter" },
    { key: "a", ctrlKey: true },
    { key: "ArrowLeft" },
    custom({ altKey: true }),
    custom({ isComposing: true }),
    custom({ keyCode: 229 } as KeyboardEventInit),
  ]) {
    expect(await send(changeNew, event)).toBe(false);
  }
  expect(changeNew.getAttribute("aria-pressed")).toBe("true");
  await act(async () => workbench().focus());
  expect(changeNew.getAttribute("aria-pressed")).toBe("false");
  expect(await send(changeNew, { key: "Escape" })).toBe(false);
});

test("dispatcher does not consume text-surface, modal, IME, AltGr or guarded commands", async () => {
  window.localStorage.setItem(storageKey, '{"openHelp":"Control+Shift+1"}');
  const help = vi.fn();
  const newChat = vi.fn();
  await show({ openHelp: { run: help }, newChat: { run: newChat, enabled: false } });
  const composer = container.querySelector("textarea")!;
  composer.focus();
  expect(await send(composer, custom())).toBe(false);
  expect(await send(composer, { key: "Enter", ctrlKey: true })).toBe(false);
  workbench().focus();
  expect(await send(container.querySelector("#inner-editor")!, custom())).toBe(false);
  const modal = container.appendChild(document.createElement("dialog"));
  modal.setAttribute("open", "");
  expect(await send(workbench(), custom())).toBe(false);
  modal.remove();
  const altGraph = stroke(custom());
  vi.spyOn(altGraph, "getModifierState").mockImplementation((key) => key === "AltGraph");
  workbench().dispatchEvent(altGraph);
  expect(altGraph.defaultPrevented).toBe(false);
  for (const event of [
    custom({ altKey: true }),
    custom({ isComposing: true }),
    custom({ repeat: true }),
    { key: "n", ctrlKey: true },
  ]) {
    expect(await send(workbench(), event)).toBe(false);
  }
  expect(help).not.toHaveBeenCalled();
  expect(newChat).not.toHaveBeenCalled();
});

test("invalid persisted bindings fail to defaults; save failures never replace active binding", async () => {
  window.localStorage.setItem(
    storageKey,
    '{"newChat":"Control+Shift+1","openHelp":"Control+Shift+1"}',
  );
  await show();
  const changeNew = change("新建聊天");
  expect(changeNew.parentElement!.querySelector("kbd")!.textContent).toBe("Ctrl+N");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage full");
  });
  await click(changeNew);
  await send(changeNew, custom());
  expect(message()).toContain("原快捷键保持不变");
  expect(changeNew.parentElement!.querySelector("kbd")!.textContent).toBe("Ctrl+N");
});

test("activity uses its configured chord without intercepting typing or AltGr", async () => {
  const run = vi.fn();
  await show({ openActivity: { run } });
  const chord = { key: "u", ctrlKey: true, altKey: true };
  expect(await send(workbench(), chord)).toBe(true);
  expect(await send(container.querySelector("textarea")!, chord)).toBe(false);
  const altGr = stroke(chord);
  vi.spyOn(altGr, "getModifierState").mockImplementation((key) => key === "AltGraph");
  workbench().dispatchEvent(altGr);
  expect(run).toHaveBeenCalledTimes(1);
  await click(change("查看活动"));
  await send(change("查看活动"), custom());
  expect(await send(workbench(), chord)).toBe(false);
  expect(await send(workbench(), custom())).toBe(true);
  expect(run).toHaveBeenCalledTimes(2);
});

test("legacy primary bindings and alternatives share dispatch, conflict checks, and independent removal", async () => {
  window.localStorage.setItem(storageKey, '{"newChat":"Control+Shift+2"}');
  const run = vi.fn();
  const commands = { newChat: { run } };
  await show(commands);
  const add = button("添加「新建聊天」的备选快捷键");
  await click(add);
  await send(add, custom());
  expect(run).not.toHaveBeenCalled();
  expect(change("新建聊天").parentElement!.textContent).toContain("Ctrl+Shift+2");
  const changeHelp = change("快捷键");
  await click(changeHelp);
  await send(changeHelp, custom());
  expect(message()).toContain("已用于「新建聊天」");
  const altFolder = button("添加「打开文件夹…」的备选快捷键");
  await click(altFolder);
  await send(altFolder, custom({ code: "Digit2" }));
  expect(message()).toContain("已用于「新建聊天」");
  const altChat = button("更改「新建聊天」的备选快捷键");
  await click(altChat);
  await send(altChat, custom({ code: "Digit2" }));
  expect(message()).toContain("已用于「新建聊天」");

  await act(async () => root.unmount());
  root = createRoot(container);
  await show(commands);
  workbench().focus();
  expect(await send(workbench(), custom())).toBe(true);
  expect(await send(workbench(), custom({ code: "Digit2" }))).toBe(true);
  expect(await send(container.querySelector("textarea")!, custom())).toBe(false);
  expect(run).toHaveBeenCalledTimes(2);
  await click(button("移除「新建聊天」的备选快捷键"));
  expect(document.activeElement).toBe(button("添加「新建聊天」的备选快捷键"));
  expect(await send(workbench(), custom())).toBe(false);
  expect(await send(workbench(), custom({ code: "Digit2" }))).toBe(true);
  await click(button("添加「新建聊天」的备选快捷键"));
  await send(button("添加「新建聊天」的备选快捷键"), custom());
  await click(reset("新建聊天"));
  expect(document.activeElement).toBe(change("新建聊天"));
  expect(await send(workbench(), custom())).toBe(false);
  expect(await send(workbench(), { key: "n", ctrlKey: true })).toBe(true);
});

function Directory() {
  const preference = useWindowShortcutPreference();
  return <ShortcutSettings windowShortcutPreference={preference} composerSubmitPreferenceEnabled />;
}

async function typeSearch(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
test("search combines category, action and current chords; Escape clears text and reset restores search focus", async () => {
  window.localStorage.setItem(storageKey, '{"alternatives":{"goBack":"Control+Shift+4"}}');
  await act(async () => root.render(<Directory />));
  const input = container.querySelector("input")!;
  const category = container.querySelector("select")!;
  const labels = () => Array.from(container.querySelectorAll("dt"), (el) => el.textContent);
  await typeSearch(input, " control + SHIFT + 4 ");
  expect(labels()).toEqual(["后退"]);
  await act(async () => {
    category.value = "项目工具";
    category.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(labels()).toEqual([]);
  expect(message()).toContain("没有匹配");
  input.focus();
  expect(await send(input, { key: "Escape", isComposing: true })).toBe(false);
  expect(await send(input, { key: "Escape" })).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(category.value).toBe("项目工具");
  expect(labels().some((label) => label?.includes("打开项目终端"))).toBe(true);
  expect(await send(input, { key: "Escape" })).toBe(false);
  await typeSearch(input, "主聊天输入框 Ctrl+B");
  await click(container.querySelector(".window-shortcut-empty button")!);
  expect(document.activeElement).toBe(input);
  expect(category.value).toBe("");
  expect(input.value).toBe("");
  await typeSearch(input, "主聊天输入框 Ctrl+B");
  expect(labels()).toEqual(["加粗在「输入区」启用 Markdown 格式快捷键"]);
  await typeSearch(input, "alt + ArrowLeft");
  expect(labels()).toEqual(["后退"]);
  await typeSearch(input, "Alt+9");
  expect(labels()).toEqual(["选择终端源目录源目录列表打开时"]);
  await typeSearch(input, "Ctrl+Shift+4");
  const edit = button("更改「后退」的备选快捷键");
  await click(edit);
  await send(edit, custom());
  expect(document.activeElement).toBe(input);
  expect(message()).toContain("没有匹配");
});

test("cross-window changes publish both bindings together and reject conflicting saved alternatives", async () => {
  const run = vi.fn();
  await show({ newChat: { run } });
  async function update(raw: string) {
    await act(async () => {
      window.localStorage.setItem(storageKey, raw);
      window.dispatchEvent(
        new StorageEvent("storage", { key: storageKey, storageArea: window.localStorage }),
      );
    });
  }
  await update('{"alternatives":{"newChat":"Control+Shift+1"}}');
  expect(await send(workbench(), custom())).toBe(true);
  await update('{"openHelp":"Control+Shift+1","alternatives":{"newChat":"Control+Shift+1"}}');
  expect(await send(workbench(), custom())).toBe(false);
  expect(await send(workbench(), { key: "n", ctrlKey: true })).toBe(true);
  expect(run).toHaveBeenCalledTimes(2);
});
