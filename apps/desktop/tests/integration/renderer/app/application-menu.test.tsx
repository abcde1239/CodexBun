// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { WindowTitlebar } from "@renderer/features/app/components/WindowTitlebar";
import {
  defaultWindowShortcutBindings,
  getWindowCommandForShortcut,
  type WindowShortcutBindings,
  type WindowCommands,
} from "@renderer/features/app/utils/windowCommands";
import { closeWindow, toggleMaximizeWindow } from "@renderer/services/platform/windowChrome";

vi.mock("@renderer/services/platform/windowChrome", () => ({
  closeWindow: vi.fn(),
  toggleMaximizeWindow: vi.fn(),
  minimizeWindow: vi.fn(),
}));
let host: HTMLDivElement;
let root: Root;
const refresh = vi.fn(async () => true);
beforeEach(() => {
  vi.clearAllMocks();
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
});
const render = (commands: WindowCommands, shortcutBindings?: WindowShortcutBindings) =>
  act(async () =>
    root.render(
      <>
        <textarea defaultValue="hello world" />
        <WindowTitlebar
          maximized={false}
          collapsed={false}
          refresh={refresh}
          onToggleSidebar={vi.fn()}
          commands={commands}
          shortcutBindings={shortcutBindings}
        />
      </>,
    ),
  );
const trigger = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("[aria-haspopup=menu]")).find(
    (item) => item.textContent === label,
  )!;
const item = (label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menu"] button')).find(
    (entry) => entry.firstChild?.textContent === label,
  )!;
const click = (el: HTMLButtonElement) => act(async () => el.click());
const key = (el: Element, name: string) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });

test("file, help and history share the caller's guarded actions; absent commands stay absent", async () => {
  const start = vi.fn(),
    back = vi.fn(),
    help = vi.fn();
  await render({
    newChat: { run: start, enabled: false, disabledReason: "正在发送" },
    goBack: { run: back },
    openHelp: { run: help },
  });
  await click(trigger("文件"));
  expect(item("新建聊天").title).toBe("正在发送");
  await click(item("新建聊天"));
  expect(start).not.toHaveBeenCalled();
  expect(item("打开文件夹…")).toBeUndefined();
  await click(item("关闭窗口"));
  await click(host.querySelector('[aria-label="关闭窗口"]')!);
  expect(closeWindow).toHaveBeenCalledTimes(2);
  await click(host.querySelector('[aria-label="后退"]')!);
  expect(host.querySelector<HTMLButtonElement>('[aria-label="前进"]')!.disabled).toBe(true);
  await click(trigger("视图"));
  await click(item("后退"));
  expect(back).toHaveBeenCalledTimes(2);
  await click(trigger("帮助"));
  await click(item("快捷键"));
  expect(help).toHaveBeenCalledOnce();
  const drag = host.querySelector(".electrobun-webkit-app-region-drag")!;
  expect(drag.childElementCount).toBe(0);
  await act(async () => {
    drag.dispatchEvent(new MouseEvent("dblclick", { button: 2, bubbles: true }));
    host
      .querySelector('[aria-label="后退"]')!
      .dispatchEvent(new MouseEvent("dblclick", { button: 0, bubbles: true }));
    expect(toggleMaximizeWindow).not.toHaveBeenCalled();
    drag.dispatchEvent(new MouseEvent("dblclick", { button: 0, bubbles: true }));
  });
  expect(toggleMaximizeWindow).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
});

test("menubar has one Tab stop, wraps, restores focus on Escape, and light-dismisses", async () => {
  await render({ newChat: { run: vi.fn() }, openHelp: { run: vi.fn() } });
  const file = trigger("文件");
  await key(file, "ArrowDown");
  expect(document.activeElement).toBe(item("新建聊天"));
  await key(item("新建聊天"), "ArrowUp");
  expect(document.activeElement).toBe(item("关闭窗口"));
  await key(item("关闭窗口"), "ArrowLeft");
  const help = trigger("帮助");
  expect(document.activeElement).toBe(help);
  expect(help.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll('[role="menubar"] [tabindex="0"]')).toHaveLength(1);
  await key(help, "End");
  await key(item("快捷键"), "Escape");
  expect(document.activeElement).toBe(help);
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await click(file);
  await act(async () => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
});

test("Edit operates on the invoker's text selection, not the menu; selection is not overwritten on title switch", async () => {
  await render({});
  const input = host.querySelector("textarea")!;
  const copy = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  try {
    await act(async () => {
      input.focus();
      input.setSelectionRange(1, 5);
      trigger("文件").focus();
    });
    await key(trigger("文件"), "ArrowRight");
    await click(item("复制"));
    expect(copy).toHaveBeenCalledWith("copy");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 5]);
    await act(async () => trigger("编辑").focus());
    await click(trigger("编辑"));
    await click(item("全选"));
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
  } finally {
    Reflect.deleteProperty(document, "execCommand");
  }
});

test("recognizes only exact, unconsumed Window accelerators and never editor shortcuts", () => {
  const match = (key: string, init: KeyboardEventInit) =>
    getWindowCommandForShortcut(new KeyboardEvent("keydown", { key, ...init }));
  expect(match("N", { ctrlKey: true })).toBe("newChat");
  expect(match("o", { ctrlKey: true })).toBe("openFolder");
  expect(match(",", { ctrlKey: true })).toBe("openSettings");
  expect(match("ArrowRight", { altKey: true })).toBe("goForward");
  expect(match("ArrowLeft", { altKey: true })).toBe("goBack");
  for (const extra of [
    { repeat: true },
    { shiftKey: true },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
  ])
    expect(match("n", { ctrlKey: true, ...extra })).toBeUndefined();
  expect(match("c", { ctrlKey: true })).toBeUndefined();
  const consumed = new KeyboardEvent("keydown", { key: "n", ctrlKey: true, cancelable: true });
  consumed.preventDefault();
  expect(getWindowCommandForShortcut(consumed)).toBeUndefined();
});

test("menu and history controls display the same configured bindings; menu retains useful focus", async () => {
  await render(
    { newChat: { run: vi.fn() }, goBack: { run: vi.fn() } },
    {
      ...defaultWindowShortcutBindings,
      newChat: "Control+Shift+1",
      goBack: "Control+Shift+2",
      alternatives: { newChat: "Control+Shift+3", goBack: "Control+Shift+4" },
    },
  );
  const title = trigger("文件");
  await key(title, "ArrowDown");
  const command = item("新建聊天");
  expect(command.querySelector("kbd")!.textContent).toBe("Ctrl+Shift+1");
  expect(command.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+1 Control+Shift+3");
  const history = host.querySelector<HTMLButtonElement>('[aria-label="后退"]')!;
  expect(history.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+2 Control+Shift+4");
  expect(history.dataset.hoverKey).toBe("Ctrl+Shift+2");
  await act(async () => {
    const shortcut = new KeyboardEvent("keydown", {
      key: "!",
      code: "Digit3",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(command.dispatchEvent(shortcut)).toBe(true); // App, not menu, consumes it.
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(title);
});
