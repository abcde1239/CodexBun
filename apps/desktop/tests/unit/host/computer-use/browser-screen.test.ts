import { beginComputerApprovalTiming } from "@host/codex/turns/computerTimings.ts";
import { expect, test, vi } from "vite-plus/test";
import { DesktopToolError } from "@host/platform/toolContract.ts";
import { openBrowser } from "@host/tools/browser/page.ts";
import {
  createBrowser,
  parseBrowserArguments,
} from "@host/tools/browser/createBrowserAutomation.ts";
import type { BrowserAction } from "@host/tools/browser/protocol.ts";

vi.mock("@host/tools/browser/page.ts", () => ({ openBrowser: vi.fn() }));

const image =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=";
const tabA = "A".repeat(32);
const tabB = "B".repeat(32);

for (const interruption of ["dialog", "error"]) {
  test(`a browser batch with a target change drops a pending image and resets continuity after a ${interruption}`, async () => {
    let dialog = false;
    let tab = tabA;
    const exit = Promise.withResolvers<void>();
    vi.mocked(openBrowser).mockResolvedValueOnce({
      actionTarget: async () => ({ binding: undefined }),
      execute: async (entry: BrowserAction) => {
        switch (entry.action) {
          case "goto_url":
            return { value: { url: entry.url } };
          case "capture_screenshot":
            return { image, screenKey: tab, value: { tab_id: tab, attached: true } };
          case "select_tab":
            tab = entry.tab_id;
            dialog = tab === tabB && interruption === "dialog";
            return { value: { tab_id: tab } };
          case "page_info":
            throw new DesktopToolError("not_allowed");
          default:
            throw new Error("Unexpected fixture action");
        }
      },
      rememberApprovedPage: async () => {},
      handoff: async () => {
        throw new Error("Unexpected handoff");
      },
      dialogState: () => (dialog ? { dialog_id: "dialog", tab_id: tab } : undefined),
      exited: exit.promise,
      close: async () => exit.resolve(),
    });
    const browser = createBrowser();
    const call = (actions: BrowserAction[]) =>
      browser.call(parseBrowserArguments({ actions }), new AbortController().signal, {
        launch: async () => {},
        action: async () => {},
      });
    try {
      const screenshot = { action: "capture_screenshot" } as const;
      const original = await call([{ action: "goto_url", url: "about:blank" }, screenshot]);
      expect(original.image).toBe(image);
      const interrupted = await call([
        screenshot,
        { action: "select_tab", tab_id: tabB },
        { action: "page_info" },
      ]);
      expect(interrupted.image).toBeUndefined();
      expect(interrupted.screen).toBe("reset");
      expect(JSON.parse(interrupted.text)).toMatchObject({
        success: false,
        results: [
          { action: "capture_screenshot", value: { attached: false, tab_id: tabA } },
          { action: "select_tab", value: { tab_id: tabB } },
        ],
        ...(interruption === "dialog" ? { paused: true } : { error: expect.any(String) }),
      });
      dialog = false;
      const returned = await call([{ action: "select_tab", tab_id: tabA }, screenshot]);
      expect(returned.image).toBe(image);
      expect(returned.screen).not.toEqual(original.screen);
    } finally {
      browser.close();
      await browser.whenClosed();
    }
  });
}

test.each(["wait", "exit"])("dedicated browser approval lifetime: %s", async (scenario) => {
  const exit = Promise.withResolvers<void>();
  const execute = vi.fn(async () => ({ value: {} }));
  vi.mocked(openBrowser).mockResolvedValueOnce({
    actionTarget: async () => ({ binding: undefined }),
    execute,
    rememberApprovedPage: async () => {},
    handoff: async () => {},
    dialogState: () => undefined,
    exited: exit.promise,
    close: async () => exit.resolve(),
  });
  const browser = createBrowser();
  const shown = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<void>();
  const call = () =>
    browser.call(
      parseBrowserArguments({ actions: [{ action: "list_tabs" }] }),
      new AbortController().signal,
      {
        launch: async () => {},
        action: async (_settings, _entries, _binding, signal) => {
          const resume = beginComputerApprovalTiming();
          shown.resolve(signal);
          try {
            await answer.promise;
          } finally {
            resume?.();
          }
        },
      },
    );
  vi.useFakeTimers();
  // Node's AbortSignal.timeout uses a native clock outside Vitest's fake timers.
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(), ms);
    return c.signal;
  });
  try {
    await call();
    const pending = call();
    const signal = await shown.promise;
    if (scenario === "exit") exit.resolve();
    await vi.advanceTimersByTimeAsync(scenario === "exit" ? 1 : 110_000);
    const cancelled = signal.aborted;
    answer.resolve();
    const outcome = await pending.catch((error: unknown) => error);
    expect(cancelled).toBe(scenario === "exit");
    expect(execute).toHaveBeenCalledTimes(scenario === "exit" ? 1 : 2);
    if (scenario === "exit") expect(outcome).toMatchObject({ code: "computer_stopped" });
    else expect(outcome).not.toBeInstanceOf(Error);
  } finally {
    answer.resolve();
    browser.close();
    await browser.whenClosed();
    timeout.mockRestore();
    vi.useRealTimers();
  }
});
