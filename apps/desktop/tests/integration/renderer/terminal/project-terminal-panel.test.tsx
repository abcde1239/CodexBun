// @vitest-environment jsdom
import {
  hostApprovalSnapshot,
  answerHostApproval,
} from "@renderer/services/platform/hostApprovals";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { ITerminalOptions } from "@xterm/xterm";
import type { DesktopRPC } from "@shared/desktopRpc.ts";
import { ProjectTerminalPanel } from "@renderer/features/terminal/components/ProjectTerminalPanel";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: vi.fn(),
}));
vi.mock("@renderer/features/terminal/components/loadXterm", () => ({
  loadXterm: async () => ({
    Terminal: FakeTerminal,
    FitAddon: class {
      proposeDimensions() {
        return size;
      }
    },
  }),
}));

const views: FakeTerminal[] = [];
let size: { cols: number; rows: number };
let viewportResize: () => void;
let finishPaint: (() => void) | undefined;
class FakeTerminal {
  cols = 80;
  rows = 24;
  textarea = Object.assign(document.createElement("textarea"), {
    className: "xterm-helper-textarea",
  });
  key?: (event: { key: string; domEvent: Pick<KeyboardEvent, "isTrusted"> }) => void;
  keyHandler?: (event: KeyboardEvent) => boolean;
  selection = false;
  buffer = { active: { cursorY: 1 } };
  screen = Object.assign(document.createElement("div"), { className: "xterm-screen" });
  options: ITerminalOptions;
  onData = vi.fn();
  onBinary = vi.fn();
  loadAddon = vi.fn();
  parser = {
    registerOscHandler: vi.fn((_id: number, _cb: () => boolean) => ({ dispose: vi.fn() })),
  };
  dispose = vi.fn(() => this.textarea.remove());
  reset = vi.fn();
  write = vi.fn((_data: string, done: () => void) => {
    finishPaint = done;
  });
  constructor(options: ITerminalOptions) {
    this.options = options;
    views.push(this);
  }
  open(el: HTMLElement) {
    this.screen.getBoundingClientRect = () => DOMRect.fromRect({ y: 8, height: 300 });
    el.append(this.textarea, this.screen);
  }
  focus() {
    this.textarea.focus();
  }
  hasSelection() {
    return this.selection;
  }
  resize(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
  }
  onKey(cb: NonNullable<FakeTerminal["key"]>) {
    this.key = cb;
    return {
      dispose: vi.fn(() => {
        this.key = undefined;
      }),
    };
  }
  attachCustomKeyEventHandler(cb: NonNullable<FakeTerminal["keyHandler"]>) {
    this.keyHandler = cb;
  }
}

type Requests = DesktopRPC["bun"]["requests"];
const handler = <K extends keyof Requests>() =>
  vi.fn<(params: Requests[K]["params"]) => Promise<Requests[K]["response"]>>();
const rpc = {
  openProjectTerminal: handler<"openProjectTerminal">(),
  readProjectTerminal: handler<"readProjectTerminal">(),
  writeProjectTerminal: handler<"writeProjectTerminal">(),
  resizeProjectTerminal: handler<"resizeProjectTerminal">(),
  closeProjectTerminal: handler<"closeProjectTerminal">(),
};
type Page = Requests["readProjectTerminal"]["response"];
const page = (overrides: Partial<Page> = {}): Page => ({
  data: "",
  cursor: 0,
  exited: false,
  exitCode: null,
  truncated: false,
  ...overrides,
});
const first = { workspacePath: "project-a", sessionId: "pty-a" };
const second = { workspacePath: "project-b", sessionId: "pty-b" };
let el: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const status = () => el.querySelector('[role="status"]')?.textContent;
const render = async (
  workspacePath = first.workspacePath,
  visible = true,
  sourceDirectories?: string[],
  onSourceDirectoryChange?: (path: string) => void,
) => {
  await act(async () =>
    root.render(
      <StrictMode>
        <ProjectTerminalPanel
          workspacePath={workspacePath}
          visible={visible}
          sourceDirectories={sourceDirectories}
          onSourceDirectoryChange={onSourceDirectoryChange}
        />
      </StrictMode>,
    ),
  );
};
const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const key = (data: string, isTrusted = true) =>
  act(async () => views.at(-1)?.key?.({ key: data, domEvent: { isTrusted } }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.documentElement.dataset.theme = "light";
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(resize: () => void) {
        viewportResize = resize;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(290);
  size = { cols: 100, rows: 20 };
  views.length = 0;
  finishPaint = undefined;
  vi.mocked(getDesktopRpc).mockResolvedValue({ request: rpc } as unknown as Awaited<
    ReturnType<typeof getDesktopRpc>
  >);
  rpc.openProjectTerminal.mockResolvedValue({ sessionId: first.sessionId });
  rpc.closeProjectTerminal.mockResolvedValue({ ok: true });
  rpc.readProjectTerminal.mockImplementation(async ({ cursor }) => page({ cursor }));
  rpc.resizeProjectTerminal.mockResolvedValue({ ok: true });
  rpc.writeProjectTerminal.mockResolvedValue({ ok: true });
  el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

test("opens a single fitted terminal on intentional visible mount in StrictMode; closes late creation before opening the new project", async () => {
  const late = Promise.withResolvers<{ sessionId: string }>();
  rpc.openProjectTerminal
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ sessionId: second.sessionId });
  await render(first.workspacePath, false);
  expect(views).toHaveLength(0);
  expect(rpc.openProjectTerminal).not.toHaveBeenCalled();
  await render();
  expect(rpc.openProjectTerminal.mock.calls).toEqual([
    [{ workspacePath: first.workspacePath, ...size }],
  ]);
  await render(second.workspacePath);
  expect(rpc.openProjectTerminal).toHaveBeenCalledTimes(1);
  expect(views[0].dispose).toHaveBeenCalledTimes(1);
  await act(async () => late.resolve({ sessionId: first.sessionId }));
  expect(rpc.closeProjectTerminal.mock.calls).toEqual([[first]]);
  expect(rpc.openProjectTerminal).toHaveBeenLastCalledWith({
    workspacePath: second.workspacePath,
    ...size,
  });
  expect(rpc.closeProjectTerminal.mock.invocationCallOrder[0]).toBeLessThan(
    rpc.openProjectTerminal.mock.invocationCallOrder[1],
  );
  expect(rpc.readProjectTerminal.mock.calls).toEqual([[{ ...second, cursor: 0 }]]);
});

test("holds one read through RPC and xterm backpressure, keeps the session hidden, and drops late pages on unmount", async () => {
  const pending = Promise.withResolvers<Page>();
  const stale = Promise.withResolvers<Page>();
  rpc.readProjectTerminal.mockReturnValueOnce(pending.promise).mockReturnValueOnce(stale.promise);
  await render();
  await tick(1000);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(1);
  const text = '<img src="x" onerror="alert(1)">\x1b[31m';
  await act(async () => pending.resolve(page({ data: text, cursor: 81, truncated: true })));
  expect(views[0].reset).toHaveBeenCalledTimes(1);
  expect(views[0].write).toHaveBeenCalledWith(text, expect.any(Function));
  expect(el.querySelector("img")).toBeNull();
  await tick(1000);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(1);
  await render(first.workspacePath, false);
  await act(async () => finishPaint?.());
  await tick(1000);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(1);
  expect(rpc.closeProjectTerminal).not.toHaveBeenCalled();
  await render();
  expect(rpc.openProjectTerminal).toHaveBeenCalledTimes(1);
  expect(rpc.readProjectTerminal).toHaveBeenLastCalledWith({ ...first, cursor: 81 });
  await act(async () => root.render(null));
  await act(async () => stale.resolve(page({ data: "stale", cursor: 86 })));
  expect(views[0].write).toHaveBeenCalledTimes(1);
  expect(rpc.closeProjectTerminal.mock.calls).toEqual([[first]]);
});

test("forwards trusted xterm keys and coalesces scoped resize; ignores protocol output, synthetic inputs, and hidden keys", async () => {
  await render();
  const view = views[0];
  expect(view.onData).not.toHaveBeenCalled();
  expect(view.onBinary).not.toHaveBeenCalled();
  expect(view.parser.registerOscHandler.mock.calls.map(([code, block]) => [code, block()])).toEqual(
    [
      [8, true],
      [52, true],
    ],
  );
  expect(view.keyHandler?.(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }))).toBe(
    false,
  );
  await key("ignored", false);
  await key("λ");
  await key("\x1b[A");
  await key("\r");
  expect(rpc.writeProjectTerminal.mock.calls).toEqual(
    ["λ", "\x1b[A", "\r"].map((data) => [{ ...first, data }]),
  );
  const resizing = Promise.withResolvers<{ ok: true }>();
  rpc.resizeProjectTerminal.mockReturnValueOnce(resizing.promise);
  await act(async () => {
    for (const cols of [102, 103, 104]) {
      size = { cols, rows: 22 };
      viewportResize();
    }
  });
  expect(rpc.resizeProjectTerminal.mock.calls).toEqual([[{ ...first, cols: 102, rows: 22 }]]);
  await act(async () => resizing.resolve({ ok: true }));
  expect(rpc.resizeProjectTerminal.mock.calls).toEqual([
    [{ ...first, cols: 102, rows: 22 }],
    [{ ...first, ...size }],
  ]);
  const toggle = document.body.appendChild(document.createElement("button"));
  try {
    toggle.focus();
    await act(async () => viewportResize());
    expect(document.activeElement).toBe(toggle);
    await render(first.workspacePath, false);
    await key("hidden");
    await render();
    expect(document.activeElement).toBe(view.textarea);
  } finally {
    toggle.remove();
  }
  expect(rpc.writeProjectTerminal).toHaveBeenCalledTimes(3);
});

test("retries transient reads with backoff without closing the process, but never replays an ambiguous write", async () => {
  rpc.readProjectTerminal.mockRejectedValueOnce(new Error("changing thread"));
  const write = Promise.withResolvers<{ ok: true }>();
  rpc.writeProjectTerminal.mockReturnValueOnce(write.promise);
  await render();
  expect(status()).toContain("正在重试");
  await key("first");
  await key("unsent suffix");
  await act(async () => write.reject(new Error("transport changed")));
  await tick(199);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(1);
  expect(rpc.closeProjectTerminal).not.toHaveBeenCalled();
  await tick(1);
  expect(rpc.readProjectTerminal.mock.calls).toEqual([
    [{ ...first, cursor: 0 }],
    [{ ...first, cursor: 0 }],
  ]);
  expect(status()).toContain("未重发");
  expect(rpc.writeProjectTerminal.mock.calls).toEqual([[{ ...first, data: "first" }]]);
  await key("new key");
  expect(rpc.writeProjectTerminal).toHaveBeenLastCalledWith({ ...first, data: "new key" });
});

test("reports output failure after bounded retries and leaves restart as an explicit action", async () => {
  rpc.readProjectTerminal.mockRejectedValue(new Error("unavailable"));
  await render();
  for (const delay of [200, 500, 1000]) await tick(delay);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(4);
  expect(rpc.closeProjectTerminal.mock.calls).toEqual([[first]]);
  expect(status()).toContain("无法读取终端输出");
  expect(el.querySelector(".project-terminal-status button")?.textContent).toContain(
    "重新启动终端",
  );
  await tick(5000);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(4);
  expect(rpc.openProjectTerminal).toHaveBeenCalledTimes(1);
});

test("paints final output before announcing exit and starts a clean session only when restarted", async () => {
  rpc.readProjectTerminal.mockResolvedValueOnce(
    page({ data: "last", cursor: 4, exited: true, exitCode: 2 }),
  );
  await render();
  expect(status()).not.toContain("已退出");
  await act(async () => finishPaint?.());
  expect(status()).toContain("代码 2");
  expect(rpc.closeProjectTerminal.mock.calls).toEqual([[first]]);
  await tick(500);
  expect(rpc.readProjectTerminal).toHaveBeenCalledTimes(1);
  rpc.openProjectTerminal.mockResolvedValueOnce({ sessionId: "restart-pty" });
  await act(async () =>
    el.querySelector<HTMLButtonElement>(".project-terminal-status button")!.click(),
  );
  expect(rpc.readProjectTerminal).toHaveBeenLastCalledWith({
    workspacePath: first.workspacePath,
    sessionId: "restart-pty",
    cursor: 0,
  });
  expect(views[0].dispose).toHaveBeenCalledOnce();
});

test("updates light and dark xterm colors without reopening the project session", async () => {
  await render();
  expect(views[0].options.theme).toMatchObject({ background: "#ffffff", foreground: "#1a1d24" });
  await act(async () => {
    document.documentElement.dataset.theme = "dark";
  });
  expect(views[0].options.theme).toMatchObject({ background: "#181818", foreground: "#dfdfdf" });
  expect(rpc.openProjectTerminal).toHaveBeenCalledTimes(1);
});

test("only the matching trusted insertText is paired with an uppercase xterm key", async () => {
  let input: EventListener | undefined;
  vi.spyOn(HTMLTextAreaElement.prototype, "addEventListener").mockImplementation(function (
    this: HTMLTextAreaElement,
    type,
    listener,
    options,
  ) {
    if (type === "input" && typeof listener === "function") input = listener;
    HTMLElement.prototype.addEventListener.call(this, type, listener, options);
  });
  await render();
  const userText = (data: string, extra: Partial<InputEvent> = {}) =>
    input!({ isTrusted: true, inputType: "insertText", data, ...extra } as InputEvent);
  await act(async () => {
    for (const letter of ["Q", "A"]) {
      views[0].key!({ key: letter, domEvent: { isTrusted: true } });
      userText(letter);
    }
    userText("synthetic", { isTrusted: false });
    userText("paste", { inputType: "insertFromPaste" });
    userText("intermediate", { isComposing: true });
    userText("文");
  });
  expect(rpc.writeProjectTerminal.mock.calls.map(([p]) => p.data).join("")).toBe("QA文");
});

const extraSource = "D:\\sources\\例 & [source]";

test("the outer tool owns a single shell across visibility changes without nested tabs", async () => {
  vi.stubGlobal("crypto", {});
  await render();
  const viewport = el.querySelector(".project-terminal-viewport");
  expect(viewport).not.toBeNull();
  expect(el.querySelector('[role="tablist"], [aria-label="新建终端"]')).toBeNull();
  await render(first.workspacePath, false);
  await render();
  expect(el.querySelector(".project-terminal-viewport")).toBe(viewport);
  expect(rpc.openProjectTerminal).toHaveBeenCalledTimes(1);
  expect(rpc.closeProjectTerminal).not.toHaveBeenCalled();
});

async function showChooser(onSourceDirectoryChange?: (path: string) => void) {
  rpc.readProjectTerminal.mockResolvedValueOnce(page({ data: "PowerShell 7\r\nPS project-a> " }));
  await render(first.workspacePath, true, [extraSource], onSourceDirectoryChange);
  expect(el.querySelector(".project-terminal-sources")).toBeNull();
  await act(async () => finishPaint?.());
  return el.querySelector<HTMLElement>(".project-terminal-sources")!;
}

function altDigit(target: Element, number: string) {
  const event = new KeyboardEvent("keydown", {
    key: number,
    altKey: true,
    cancelable: true,
    bubbles: true,
  });
  target.dispatchEvent(event);
  return event;
}

test("only the visible terminal publishes its start directory, including on return", async () => {
  const publish = vi.fn();
  const chooser = await showChooser(publish);
  const pending = Promise.withResolvers<{ sessionId: string }>();
  rpc.openProjectTerminal.mockReturnValueOnce(pending.promise);
  await act(async () => chooser.querySelectorAll("button")[1].click());
  await render(first.workspacePath, false, [extraSource], publish);
  publish.mockClear();
  await act(async () => pending.resolve({ sessionId: "source-pty" }));
  expect(publish.mock.calls.flat()).not.toContain(extraSource);
  await render(first.workspacePath, true, [extraSource], publish);
  expect(publish).toHaveBeenLastCalledWith(extraSource);
  expect(rpc.openProjectTerminal).toHaveBeenCalledTimes(2);
});

test("positions the one-time chooser below painted output and commits primary on the first ordinary key", async () => {
  const chooser = await showChooser();
  expect(chooser.style.top).toContain("38px");
  expect(chooser.querySelector('[data-primary="true"]')?.textContent).toBe("1project-a");
  const outside = document.body.appendChild(document.createElement("textarea"));
  try {
    outside.focus();
    await act(async () => {
      expect(altDigit(outside, "2").defaultPrevented).toBe(false);
      expect(altDigit(views[0].textarea, "9").defaultPrevented).toBe(false);
    });
  } finally {
    outside.remove();
  }
  expect(rpc.openProjectTerminal).toHaveBeenCalledOnce();
  expect(rpc.writeProjectTerminal).not.toHaveBeenCalled();
  await key("q");
  expect(el.contains(chooser)).toBe(false);
  expect(rpc.writeProjectTerminal.mock.calls).toEqual([[{ ...first, data: "q" }]]);
  await render(first.workspacePath, false, [extraSource]);
  await render(first.workspacePath, true, [extraSource]);
  expect(el.querySelector(".project-terminal-sources")).toBeNull();
});

test.each(["click", "shortcut"] as const)(
  "%s replaces the primary terminal once and queues the first key and arrows for the selected cwd",
  async (selection) => {
    const onSourceDirectoryChange = vi.fn();
    const chooser = await showChooser(onSourceDirectoryChange);
    const pending = Promise.withResolvers<{ sessionId: string }>();
    rpc.openProjectTerminal.mockReturnValueOnce(pending.promise);
    await act(async () => {
      if (selection === "click") chooser.querySelectorAll("button")[1].click();
      else expect(altDigit(views[0].textarea, "2").defaultPrevented).toBe(true);
      const next = views.at(-1)!;
      expect(document.activeElement).toBe(next.textarea);
      next.key!({ key: "x", domEvent: { isTrusted: true } });
      for (const arrow of ["A", "B", "C", "D"]) {
        next.key!({ key: `\x1b[${arrow}`, domEvent: { isTrusted: true } });
      }
    });
    expect(el.contains(chooser)).toBe(false);
    expect(rpc.openProjectTerminal.mock.calls).toEqual([
      [{ workspacePath: first.workspacePath, ...size }],
      [{ workspacePath: first.workspacePath, ...size, sourceDirectory: extraSource }],
    ]);
    expect(rpc.closeProjectTerminal.mock.calls).toEqual([[first]]);
    expect(rpc.writeProjectTerminal).not.toHaveBeenCalled();
    expect(onSourceDirectoryChange.mock.calls).toEqual([[first.workspacePath]]);
    await act(async () => pending.resolve({ sessionId: "selected-pty" }));
    expect(onSourceDirectoryChange.mock.calls).toEqual([[first.workspacePath], [extraSource]]);
    expect(rpc.writeProjectTerminal.mock.calls).toEqual([
      [
        {
          workspacePath: first.workspacePath,
          sessionId: "selected-pty",
          data: "x\x1b[A\x1b[B\x1b[C\x1b[D",
        },
      ],
    ]);
  },
);

test("requires one-time confirmation for trusted multiline paste and cancels on hide", async () => {
  const clipboardListeners = new Map<string, EventListener>();
  // jsdom cannot manufacture trusted browser events. Capture just the callbacks
  // attached to the viewport and invoke them with controlled event provenance.
  vi.spyOn(HTMLElement.prototype, "addEventListener").mockImplementation(function (
    this: HTMLElement,
    type,
    listener,
    options,
  ) {
    if (typeof listener === "function" && this.classList.contains("project-terminal-viewport"))
      clipboardListeners.set(type, listener);
    Element.prototype.addEventListener.call(this, type, listener, options);
  });
  function clipboardEvent(type: string, isTrusted: boolean, data = "") {
    const event = {
      isTrusted,
      clipboardData: { getData: vi.fn(() => data) },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    clipboardListeners.get(type)?.(event as unknown as ClipboardEvent);
    return event;
  }
  await render();
  views[0].selection = true;
  expect(clipboardEvent("copy", true).preventDefault).not.toHaveBeenCalled();
  expect(clipboardEvent("copy", false).preventDefault).toHaveBeenCalledOnce();
  views[0].selection = false;
  expect(clipboardEvent("copy", true).preventDefault).toHaveBeenCalledOnce();
  expect(clipboardEvent("cut", true).preventDefault).toHaveBeenCalledOnce();
  expect(clipboardEvent("paste", false, "synthetic").clipboardData.getData).not.toHaveBeenCalled();
  await act(async () => {
    for (const data of ["\x1b[31m", "\t", "line\u2028break"]) {
      expect(clipboardEvent("paste", true, data).preventDefault).toHaveBeenCalledOnce();
    }
  });
  expect(status()).toContain("控制字符");
  expect(rpc.writeProjectTerminal).not.toHaveBeenCalled();
  await act(async () => {
    const event = clipboardEvent("paste", true, "你好 clipboard\r\n");
    expect(event.clipboardData.getData).toHaveBeenCalledWith("text/plain");
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });
  expect(rpc.writeProjectTerminal.mock.calls).toEqual([[{ ...first, data: "你好 clipboard" }]]);
  const paste = () => {
    clipboardEvent("paste", true, "one\r\ntwo\n");
    return hostApprovalSnapshot()[0];
  };
  const denied = paste();
  expect(denied.details).toBe("one\ntwo");
  await act(async () => answerHostApproval(denied, "deny"));
  expect(rpc.writeProjectTerminal).toHaveBeenCalledTimes(1);
  await act(async () => answerHostApproval(paste(), "once"));
  expect(rpc.writeProjectTerminal).toHaveBeenLastCalledWith({ ...first, data: "one\rtwo" });
  const stale = paste();
  await render(first.workspacePath, false);
  expect(hostApprovalSnapshot()).toHaveLength(0);
  await act(async () => answerHostApproval(stale, "once"));
  expect(rpc.writeProjectTerminal).toHaveBeenCalledTimes(2);
});

test("retries an unacknowledged resize only once for the same size without replaying input", async () => {
  rpc.resizeProjectTerminal
    .mockRejectedValueOnce(new Error("timeout"))
    .mockRejectedValueOnce(new Error("timeout"));
  await render();
  await key("first");
  size = { cols: 102, rows: 22 };
  await act(async () => viewportResize());
  await act(async () => viewportResize());
  await tick(249);
  expect(rpc.resizeProjectTerminal).toHaveBeenCalledExactlyOnceWith({ ...first, ...size });
  await tick(1);
  expect(rpc.resizeProjectTerminal).toHaveBeenCalledTimes(2);
  expect(rpc.resizeProjectTerminal).toHaveBeenLastCalledWith({ ...first, ...size });
  await act(async () => viewportResize());
  await tick(500);
  expect(rpc.resizeProjectTerminal).toHaveBeenCalledTimes(2);
  size = { cols: 103, rows: 22 };
  await act(async () => viewportResize());
  expect(rpc.resizeProjectTerminal).toHaveBeenCalledTimes(3);
  expect(rpc.resizeProjectTerminal).toHaveBeenLastCalledWith({ ...first, ...size });
  expect(rpc.writeProjectTerminal).toHaveBeenCalledExactlyOnceWith({ ...first, data: "first" });
});
