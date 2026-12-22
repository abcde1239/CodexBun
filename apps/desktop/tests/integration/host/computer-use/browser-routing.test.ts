import { expect, test, vi } from "vite-plus/test";
import { prepareDesktopToolSpecs } from "@host/codex/turns/desktopToolProtocol.ts";
import { DesktopToolError } from "@host/platform/toolContract.ts";
import {
  browserSpec,
  createBrowserRouter,
  parseBrowserToolArguments,
} from "@host/tools/browser/router.ts";
import { openBrowser } from "@host/tools/browser/page.ts";
import { dailyApproval } from "@host/tools/computer/actionPolicy.ts";

vi.mock("@host/tools/browser/page.ts", () => ({ openBrowser: vi.fn() }));

test("registers the browser schema within the desktop tool protocol limits", () => {
  expect(prepareDesktopToolSpecs([browserSpec])).toMatchObject([
    {
      name: "browser_exec",
      description: expect.stringContaining(
        "Discover without IDs lists windows; with multiple, recheck the intended pid and window_id with discover. Page_info reads a verified pair without navigating.",
      ),
    },
  ]);
});

test("preflights the same public navigation action against the selected profile's capabilities", () => {
  const url = "https://example.test/";
  for (const profile of ["fresh", "saved"]) {
    expect(
      parseBrowserToolArguments({ profile, actions: [{ action: "goto_url", url }] }),
    ).toMatchObject({
      kind: "dedicated",
      request: { profile, actions: [{ action: "goto_url", url }] },
    });
  }
  const target = { pid: 12, window_id: 34 };
  const actions = [{ action: "goto_url", url, ...target }];
  expect(parseBrowserToolArguments({ profile: "user", actions })).toEqual({
    kind: "user",
    action: { action: "open_url", url, ...target },
  });
  for (const delivery_mode of ["background", "foreground"] as const) {
    const request = parseBrowserToolArguments({
      profile: "user",
      actions: [{ ...actions[0], delivery_mode }],
    });
    expect(request).toEqual({
      kind: "user",
      action: { action: "open_url", url, ...target, delivery_mode },
    });
    if (request.kind !== "user") throw new Error("Expected user Chrome");
    expect(dailyApproval(request.action).capabilities).toEqual(
      delivery_mode === "background" ? ["navigate", "read"] : ["navigate", "focus", "read"],
    );
  }
  for (const request of [
    { profile: "user", actions: [{ ...actions[0], delivery_mode: "auto" }] },
    { profile: "user", actions: [{ action: "page_info", ...target, delivery_mode: "foreground" }] },
    { profile: "fresh", actions: [{ action: "goto_url", url, delivery_mode: "background" }] },
    { profile: "user", actions: [{ action: "goto_url", url }] },
    { profile: "user", actions: [{ action: "goto_url", url: "http://example.test/", ...target }] },
    { profile: "user", actions: [{ action: "click", selector: "button" }] },
    { profile: "user", actions, headed: true },
    { profile: "fresh", actions },
  ]) {
    expect(() => parseBrowserToolArguments(request)).toThrow(
      expect.objectContaining({ code: "invalid_arguments" }),
    );
  }
});

test("user Chrome accepts only a same-window navigation and read pair or one exact-window screenshot", () => {
  const target = { pid: 12, window_id: 34 };
  const goto = { action: "goto_url", url: "https://example.test/", ...target };
  const read = { action: "page_info", ...target };
  const capture = { action: "capture_screenshot", ...target };
  const parse = (...actions: object[]) => parseBrowserToolArguments({ profile: "user", actions });
  expect(parse(goto, read)).toEqual({
    kind: "user",
    action: { ...goto, action: "open_url", page_info: true },
  });
  expect(parse(capture)).toEqual({ kind: "user_capture", ...target });
  for (const actions of [
    [read, goto],
    [goto, { ...read, pid: 13 }],
    [goto, { ...read, window_id: 35 }],
    [goto, read, read],
    [goto, goto],
    [goto, capture],
    [{ ...goto, page_info: true }],
    [{ ...capture, tab_id: "0".repeat(32) }],
    [{ action: "capture_screenshot", pid: target.pid }],
  ]) {
    expect(() => parse(...actions)).toThrow(expect.objectContaining({ code: "invalid_arguments" }));
  }
});

test("reports retained settings when reusing a saved session and rejects an explicit profile switch", async () => {
  const browser = {
    exited: new Promise<void>(() => {}),
    close: vi.fn(async () => {}),
    actionTarget: vi.fn(async () => ({})),
    execute: vi.fn(async () => ({ value: [] })),
    dialogState: () => undefined,
    setSignal: vi.fn(),
  };
  const pipe = vi.mocked(openBrowser);
  pipe.mockResolvedValue(browser as unknown as Awaited<ReturnType<typeof openBrowser>>);
  const router = createBrowserRouter({ resolveDriver: vi.fn() });
  const permission = vi.fn(async () => {});
  const signal = new AbortController().signal;
  const list = { session: "chosen", actions: [{ action: "list_tabs" }] };
  const call = (input: Record<string, unknown>) => {
    const request = parseBrowserToolArguments(input);
    if (request.kind !== "dedicated") throw new Error("Expected dedicated Chrome");
    return router.call(request, signal, permission);
  };
  try {
    const started = await call({ ...list, profile: "saved", headed: true });
    expect(JSON.parse(started.text)).toMatchObject({
      session: "chosen",
      profile: "saved",
      headed: true,
    });
    expect(pipe).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ profile: "saved", headed: true }),
      expect.any(AbortSignal),
    );
    const approvals = permission.mock.calls.length;
    const executions = browser.execute.mock.calls.length;
    await expect(call({ ...list, profile: "fresh" })).rejects.toMatchObject({
      code: "invalid_arguments",
    });
    expect(permission).toHaveBeenCalledTimes(approvals);
    expect(browser.execute).toHaveBeenCalledTimes(executions);
    const reused = await call(list);
    expect(JSON.parse(reused.text)).toMatchObject({
      session: "chosen",
      profile: "saved",
      headed: true,
    });
    expect(pipe).toHaveBeenCalledTimes(1);
  } finally {
    router.close();
  }
});

test("reports a missing selected page without launch or approval, distinct from a refusal", async () => {
  vi.mocked(openBrowser).mockClear();
  const resolveDriver = vi.fn();
  const router = createBrowserRouter({ resolveDriver });
  const refusal = new DesktopToolError("not_allowed");
  const permission = vi.fn(async () => {
    throw refusal;
  });
  const signal = new AbortController().signal;
  const run = (profile: "fresh" | "saved", actions: object[]) => {
    const request = parseBrowserToolArguments({ profile, actions });
    if (request.kind !== "dedicated") throw new Error("Expected dedicated Chrome");
    return router.call(request, signal, permission);
  };
  try {
    for (const profile of ["fresh", "fresh", "saved"] as const) {
      await expect(run(profile, [{ action: "page_info" }])).rejects.toMatchObject({
        code: "browser_no_selected_page",
        message:
          "This dedicated browser session has no selected page. No browser was launched. A page read requires a selected page.",
      });
    }
    await expect(
      run("fresh", [{ action: "page_info", tab_id: "0".repeat(32) }]),
    ).rejects.toMatchObject({ code: "changed" });
    await expect(run("fresh", [{ action: "extract" }])).rejects.toMatchObject({
      code: "not_allowed",
    });
    expect(permission).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();

    await expect(run("fresh", [{ action: "goto_url", url: "https://example.test/" }])).rejects.toBe(
      refusal,
    );
    expect(permission).toHaveBeenCalledOnce();
    expect(openBrowser).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
  } finally {
    router.close();
  }
});
