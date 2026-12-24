import { invalidateWorktree } from "@renderer/services/projectTools/worktreeChanges";
import { confirmViewAction } from "@renderer/services/platform/hostApprovals";
import { terminalMessages as copy } from "../locale";
import type { IDisposable, ITheme, Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import {
  closeProjectTerminal,
  openProjectTerminal,
  readProjectTerminal,
  resizeProjectTerminal,
  writeProjectTerminal,
} from "@renderer/services/projectTools/terminal";

import { loadXterm } from "./loadXterm";

type Scope = Parameters<typeof closeProjectTerminal>[0];
type Size = { cols: number; rows: number };
export type TerminalState =
  | { kind: "opening" }
  | { kind: "running"; truncated: boolean; notice?: string }
  | { kind: "exited"; exitCode: number | null }
  | { kind: "error"; message: string };

const POLL_BUSY_MS = 40;
const POLL_IDLE_MS = 100;
const INPUT_LIMIT = 65_536;
const utf8 = new TextEncoder();
const READ_RETRY_MS = [200, 500, 1000] as const;
const unconfirmedWrite = copy.writeUnconfirmed;

// The host owns one terminal per window. A quick close/reopen must wait until
// the old open has either failed or yielded a session that we have closed.
let loadedXterm: Awaited<ReturnType<typeof loadXterm>> | undefined;
let lifecycle: Promise<unknown> = Promise.resolve();
function transition<T>(task: () => Promise<T>) {
  const result = lifecycle.then(task);
  lifecycle = result.catch(() => {});
  return result;
}

function palette(element: HTMLElement): ITheme {
  const style = getComputedStyle(element);
  const dark = document.documentElement.dataset.theme === "dark";
  const foreground =
    style.getPropertyValue("--terminal-foreground").trim() || (dark ? "#dfdfdf" : "#1a1d24");
  return {
    background:
      style.getPropertyValue("--terminal-background").trim() || (dark ? "#181818" : "#ffffff"),
    foreground,
    cursor: foreground,
    selectionBackground: style.getPropertyValue("--terminal-selection").trim() || "#649bff55",
  };
}

function sameSize(left: Size | undefined, right: Size) {
  return left?.cols === right.cols && left.rows === right.rows;
}

export function attachProjectTerminal(
  viewport: HTMLElement,
  workspacePath: string,
  update: (state: TerminalState) => void,
  options: {
    sourceDirectory?: string;
    onInput: () => void;
    updatePromptBottom: (pixels: number) => void;
  },
) {
  let visible = false;
  let pendingPaste: AbortController | undefined;
  function cancelPaste() {
    pendingPaste?.abort();
    pendingPaste = undefined;
  }
  let disposed = false;
  let started = false;
  let acceptsInput = false;
  let hasInput = false;
  // An interactive shell has no reliable per-command completion signal.
  let inputSinceVisit = false;
  function flushWorktreeHint() {
    if (!inputSinceVisit) return;
    inputSinceVisit = false;
    invalidateWorktree(workspacePath);
  }
  let painted = false;
  let terminal: Terminal | undefined;
  let fit: FitAddon | undefined;
  let scope: Scope | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let nextInput = "";
  let nextInputBytes = 0;
  let writing = false;
  let resizing = false;
  let sizeApplied: Size | undefined;
  let sizeAttempts = 0;
  let sizeRetry: ReturnType<typeof setTimeout> | undefined;
  let sizeWanted: Size | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let themeObserver: MutationObserver | undefined;
  let cursor = 0;
  let truncated = false;
  let readFailures = 0;
  let inputNotice: string | undefined;
  let pairedText: string | undefined;
  let pairTimer: ReturnType<typeof setTimeout> | undefined;
  const subscriptions: IDisposable[] = [];
  const domListeners = new AbortController();
  function clearPair() {
    clearTimeout(pairTimer);
    pairedText = undefined;
  }

  // A printable onKey or IME commit may also produce a native insertText in
  // the same keystroke. Expire the pairing before unrelated input can use it.
  function pairText(data: string) {
    clearPair();
    pairedText = data;
    pairTimer = setTimeout(clearPair, 0);
  }

  function stopPolling() {
    clearTimeout(timer);
    timer = undefined;
  }

  function retire() {
    cancelPaste();
    stopPolling();
    clearTimeout(sizeRetry);
    sizeRetry = undefined;
    acceptsInput = false;
    const previous = scope;
    scope = undefined;
    nextInput = "";
    nextInputBytes = 0;
    if (terminal) terminal.options.disableStdin = true;
    if (previous) void transition(() => closeProjectTerminal(previous)).catch(() => {});
  }

  function fail(message: string) {
    if (disposed) return;
    retire();
    update({ kind: "error", message });
  }

  function schedule(delay: number) {
    if (!visible || !scope || reading || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void poll();
    }, delay);
  }

  async function poll() {
    const owner = scope;
    const view = terminal;
    if (!visible || !owner || !view || reading) return;
    reading = true;
    let delay = POLL_IDLE_MS;
    try {
      const page = await readProjectTerminal({ ...owner, cursor });
      if (scope !== owner || disposed) return;
      if (readFailures) {
        readFailures = 0;
        updateRunning();
      }
      cursor = page.cursor;
      if (page.truncated) {
        // A truncated page can begin halfway through an escape sequence.
        view.reset();
        truncated = true;
        updateRunning();
      }
      if (page.data) {
        delay = POLL_BUSY_MS;
        // Backpressure: hold the single read slot until xterm consumes this page.
        await new Promise<void>((resolve) => view.write(page.data, resolve));
        if (scope === owner) {
          painted = true;
          measurePrompt();
        }
      }
      if (scope === owner && page.exited) {
        retire();
        flushWorktreeHint();
        update({ kind: "exited", exitCode: page.exitCode });
      }
    } catch {
      if (scope === owner) {
        const retry = READ_RETRY_MS[readFailures++];
        if (retry === undefined) fail(copy.outputFailed);
        else {
          delay = retry;
          updateRunning();
        }
      }
    } finally {
      reading = false;
      schedule(delay);
    }
  }

  function updateRunning() {
    update({
      kind: "running",
      truncated,
      notice: readFailures ? copy.readRetry : inputNotice,
    });
  }

  async function flushInput() {
    const owner = scope;
    if (writing || !owner || !nextInput) return;
    writing = true;
    const data = nextInput;
    nextInput = "";
    nextInputBytes = 0;
    try {
      const receipt = await writeProjectTerminal({ ...owner, data });
      if (receipt?.ok !== true) throw new Error(unconfirmedWrite);
    } catch {
      // Do not replay this input or the queued suffix after an ambiguous write.
      if (scope === owner) {
        nextInput = "";
        nextInputBytes = 0;
        inputNotice = unconfirmedWrite;
        updateRunning();
      }
    } finally {
      writing = false;
      void flushInput();
    }
  }

  function sendInput(data: string) {
    cancelPaste();
    if (!visible || !acceptsInput || !data) return;
    const bytes = utf8.encode(data).byteLength;
    if (nextInputBytes + bytes > INPUT_LIMIT) {
      fail(copy.inputQueueFull);
      return;
    }
    if (inputNotice) {
      inputNotice = undefined;
      if (scope) updateRunning();
    }
    inputSinceVisit = true;
    if (!hasInput) {
      hasInput = true;
      options.onInput();
    }
    nextInputBytes += bytes;
    nextInput += data;
    void flushInput();
  }

  async function flushSize() {
    const owner = scope;
    const size = sizeWanted;
    if (
      !visible ||
      !owner ||
      !size ||
      resizing ||
      sizeRetry !== undefined ||
      sizeAttempts >= 2 ||
      sameSize(sizeApplied, size)
    )
      return;
    resizing = true;
    sizeAttempts++;
    try {
      await resizeProjectTerminal({ ...owner, ...size });
      if (scope === owner) sizeApplied = size;
    } catch {
      if (scope !== owner) return;
      // The PTY may have changed size before the acknowledgement failed.
      sizeApplied = undefined;
      schedule(0);
      if (sizeWanted === size && sizeAttempts < 2) {
        sizeRetry = setTimeout(() => {
          sizeRetry = undefined;
          void flushSize();
        }, 250);
      }
    } finally {
      resizing = false;
      void flushSize();
    }
  }

  function measurePrompt() {
    if (!painted || hasInput || !terminal) return;
    const screen = viewport.querySelector(".xterm-screen");
    if (!screen) return;
    const bounds = screen.getBoundingClientRect();
    const rowHeight = bounds.height / terminal.rows;
    const row = terminal.buffer.active.cursorY + 1;
    options.updatePromptBottom(bounds.top - viewport.getBoundingClientRect().top + row * rowHeight);
  }

  function measure() {
    if (!visible || !terminal || !fit || !viewport.clientWidth || !viewport.clientHeight) return;
    const proposed = fit.proposeDimensions();
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
    const cols = Math.min(500, Math.max(2, proposed.cols));
    const rows = Math.min(300, Math.max(1, proposed.rows));
    if (!sameSize(terminal, { cols, rows })) terminal.resize(cols, rows);
    if (!sameSize(sizeWanted, { cols, rows })) {
      sizeWanted = { cols, rows };
      sizeAttempts = 0;
      clearTimeout(sizeRetry);
      sizeRetry = undefined;
    }
    measurePrompt();
    void flushSize();
  }

  async function start() {
    const origin = document.activeElement;
    try {
      const { Terminal, FitAddon } =
        options.sourceDirectory !== undefined && loadedXterm
          ? loadedXterm
          : (loadedXterm = await loadXterm());
      if (disposed) return;
      const view = new Terminal({
        cursorBlink: false,
        fontSize: 12,
        fontFamily: getComputedStyle(viewport).fontFamily || "Consolas, monospace",
        scrollback: 5000,
        minimumContrastRatio: 4.5,
        disableStdin: true,
        theme: palette(viewport),
        // No link provider, window operations, or platform link callbacks.
        windowOptions: {},
        linkHandler: { activate() {}, allowNonHttpProtocols: false },
      });
      terminal = view;
      fit = new FitAddon();
      view.loadAddon(fit);
      view.open(viewport);
      view.textarea?.setAttribute("aria-label", copy.input);
      view.textarea?.setAttribute("aria-description", copy.leaveInput);
      // Do not subscribe to onData/onBinary: xterm sends unsolicited protocol
      // responses through those same events. Only trusted local input is routed.
      subscriptions.push(
        view.onKey(({ key, domEvent }) => {
          if (!domEvent.isTrusted || domEvent.isComposing) return;
          // xterm emits a trusted key event and (for printable keys) a native
          // input event. Route the key immediately and consume its duplicate
          // input event; composition is handled by the input/composition paths.
          if (
            !domEvent.isComposing &&
            !domEvent.ctrlKey &&
            !domEvent.metaKey &&
            !domEvent.altKey &&
            key.length === 1
          )
            pairText(key);
          sendInput(key);
        }),
        view.parser.registerOscHandler(8, () => true), // OSC hyperlinks
        view.parser.registerOscHandler(52, () => true), // OSC clipboard
      );
      view.attachCustomKeyEventHandler(
        (event) =>
          !(event.key === "Tab" && event.shiftKey) &&
          !(
            (event.ctrlKey || event.metaKey) &&
            (event.key.toLowerCase() === "v" ||
              (event.key.toLowerCase() === "c" && view.hasSelection()))
          ),
      );
      const signal = domListeners.signal;
      // Xterm's input and composition paths do not emit onKey (e.g. CJK IME).
      view.textarea?.addEventListener(
        "input",
        (event) => {
          if (
            !event.isTrusted ||
            event.isComposing ||
            event.inputType !== "insertText" ||
            !event.data
          )
            return;
          const duplicate = pairedText === event.data;
          clearPair();
          if (!duplicate) sendInput(event.data);
        },
        { signal },
      );
      view.textarea?.addEventListener(
        "compositionend",
        (event) => {
          if (!event.isTrusted || !event.data) return;
          pairText(event.data);
          sendInput(event.data);
        },
        { signal },
      );
      function intercept(event: Event) {
        event.preventDefault();
        event.stopPropagation();
      }
      const capture = { capture: true, signal };
      viewport.addEventListener("cut", intercept, capture);
      viewport.addEventListener(
        "copy",
        (event) => {
          // Allow xterm to copy the selected text only as a browser-issued user action.
          if (!event.isTrusted || !view.hasSelection()) intercept(event);
        },
        capture,
      );
      viewport.addEventListener(
        "paste",
        (event) => {
          intercept(event);
          if (!event.isTrusted || !visible || !acceptsInput) return;
          cancelPaste();
          const data = event.clipboardData?.getData("text/plain");
          if (!data) return;
          const text = data.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
          if (!text) return;
          const multiline = text.includes("\n");
          if (
            /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replaceAll("\n", "")) ||
            utf8.encode(data).byteLength > (multiline ? 16384 : INPUT_LIMIT)
          ) {
            inputNotice = copy.invalidPaste;
            if (scope) updateRunning();
            return;
          }
          if (!multiline) {
            sendInput(text);
            return;
          }
          const owner = scope;
          if (!owner) return;
          const controller = new AbortController();
          pendingPaste = controller;
          void confirmViewAction(copy.confirmPaste, text, controller.signal).then((accepted) => {
            if (pendingPaste !== controller) return;
            pendingPaste = undefined;
            if (accepted && !disposed && visible && acceptsInput && scope === owner)
              sendInput(text.replaceAll("\n", "\r"));
          });
        },
        capture,
      );
      resizeObserver = new ResizeObserver(measure);
      resizeObserver.observe(viewport);
      themeObserver = new MutationObserver(() => {
        view.options.theme = palette(viewport);
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      // Capture trusted input before waiting for the host to return its session ID.
      // The bounded queue stays local until that specific session is established.
      acceptsInput = true;
      view.options.disableStdin = false;
      if (
        visible &&
        (document.activeElement === origin || document.activeElement === document.body)
      )
        view.focus();
      measure();
      await transition(async () => {
        if (disposed || !acceptsInput) return;
        const dimensions = sizeWanted ?? { cols: view.cols, rows: view.rows };
        const { sessionId } = await openProjectTerminal({
          workspacePath,
          ...dimensions,
          ...(options.sourceDirectory === undefined
            ? {}
            : { sourceDirectory: options.sourceDirectory }),
        });
        const opened = { workspacePath, sessionId };
        if (disposed || !acceptsInput) {
          await closeProjectTerminal(opened);
          return;
        }
        scope = opened;
        sizeApplied = dimensions;
      });
      if (disposed || !scope) return;
      updateRunning();
      void flushInput();
      void flushSize();
      void poll();
    } catch {
      fail(copy.startFailed);
    }
  }

  return {
    focus() {
      if (visible && acceptsInput) terminal?.focus();
    },
    setVisible(next: boolean) {
      if (visible === next) return;
      visible = next;
      if (!visible) cancelPaste();
      if (!next) {
        flushWorktreeHint();
        stopPolling();
        return;
      }
      if (!started) {
        started = true;
        void start();
        return;
      }
      measure();
      if (acceptsInput) terminal?.focus();
      void poll();
    },
    dispose() {
      flushWorktreeHint();
      disposed = true;
      retire();
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      domListeners.abort();
      clearPair();
      for (const subscription of subscriptions) subscription.dispose();
      terminal?.dispose();
    },
  };
}
