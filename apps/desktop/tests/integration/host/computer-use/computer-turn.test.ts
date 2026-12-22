import { resolve } from "node:path";
import { connectNativeTransport } from "@host/platform/windows/cua/nativeTransport.ts";
import { parseNativeToolReply } from "@host/platform/windows/cua/nativeReply.ts";
import { expect, test, vi } from "vite-plus/test";
import {
  createDesktopToolTurn,
  prepareDesktopToolSpecs,
} from "@host/codex/turns/desktopToolProtocol.ts";
import {
  ComputerObservation,
  DesktopToolError,
  type DesktopToolRequest,
} from "@host/platform/toolContract.ts";
import {
  createComputerTurn,
  computerToolSpecs,
  type ComputerRuntime,
} from "@host/workspace/turns/computerTurn.ts";
import type { AuthorizeComputerAction } from "@host/tools/computer/windowRequest.ts";
import { resolveDailyChromeProfile } from "@host/platform/windows/browser/dailyChromeProfiles.ts";
import type { BrowserApprovals } from "@host/tools/browser/createBrowserAutomation.ts";
import { createScreenDelivery } from "@host/platform/observationScreen.ts";
import type { DailyBrowserRequest } from "@host/tools/browser/userProfile/protocol.ts";
import type { DailyLaunchPlan } from "@host/tools/browser/userProfile/launchPlan.ts";

const backends = vi.hoisted(() => ({
  native: {
    call: vi.fn(),
    close: vi.fn(),
    approvalBinding: vi.fn(),
    discoveryScope: vi.fn(),
    preflight: vi.fn(),
    backgroundWindow: vi.fn(),
    prepare: vi.fn((args: Record<string, unknown>) => args),
  },
  createNative: vi.fn(),
  browser: { call: vi.fn(), execute: vi.fn(), close: vi.fn() },
  createBrowser: vi.fn(),
  createDailyBrowser: vi.fn(),
  daily: {
    call: vi.fn(),
    discoveryScope: vi.fn(),
    dailyVisualPage: vi.fn(),
    preflight: vi.fn(),
    pickerTarget: vi.fn(),
    close: vi.fn(),
  },
}));
vi.mock("@host/tools/computer/nativeSession.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/tools/computer/nativeSession.ts")>()),
  createNativeSession: backends.createNative,
}));
vi.mock("@host/platform/windows/cua/nativeTransport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/platform/windows/cua/nativeTransport.ts")>()),
  connectNativeTransport: vi.fn(),
}));
vi.mock("@host/tools/browser/session.ts", () => ({
  createBrowser: backends.createBrowser,
}));
vi.mock("@host/tools/browser/userProfile/session.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/tools/browser/userProfile/session.ts")>()),
  createDailyBrowser: backends.createDailyBrowser,
}));

vi.mock("@host/platform/windows/browser/dailyChromeProfiles.ts", () => ({
  resolveDailyChromeProfile: vi.fn(),
}));

const web: DesktopToolRequest = {
  name: "browser_exec",
  arguments: {
    actions: [{ action: "new_tab", url: "https://example.test/" }, { action: "page_info" }],
    session: "A",
  },
  threadId: "thread",
  turnId: "turn",
  callId: "1",
};
const native = {
  ...web,
  name: "computer_use",
  arguments: { action: "capture", mode: "ax" },
  callId: "2",
};
function userBrowser<Action extends Record<string, unknown>>(action: Action) {
  return { ...web, arguments: { profile: "user", actions: [action] }, callId: "3" };
}
const daily = userBrowser({ action: "launch" });
const settings = { session: "A", profile: "fresh", headed: false } as const;
const initialActions = [
  { action: "new_tab", url: "https://example.test/" },
  { action: "page_info" },
] as const;

function setup(
  readChromeProfile?: () => Promise<string>,
  exclusive: ComputerRuntime["exclusive"] = (signal, run) => run(signal),
  waitForForegroundIdle?: ComputerRuntime["waitForForegroundIdle"],
) {
  vi.resetAllMocks();
  backends.createNative.mockReturnValue(backends.native);
  backends.native.prepare.mockImplementation((args) => args);
  backends.createBrowser.mockReturnValue(backends.browser);
  backends.createDailyBrowser.mockReturnValue(backends.daily);
  backends.browser.call.mockImplementation(
    async (args, signal: AbortSignal, approval: BrowserApprovals) => {
      const guard = await approval.launch(settings, initialActions, "https://example.test", signal);
      signal.throwIfAborted();
      guard?.();
      approval.releaseDispatchTracking?.();
      approval.markDispatched?.();
      backends.browser.execute(args);
      return new ComputerObservation("page");
    },
  );
  backends.native.call.mockResolvedValue(new ComputerObservation("window"));
  backends.daily.call.mockResolvedValue(new ComputerObservation("daily"));
  backends.daily.preflight.mockImplementation((request: DailyBrowserRequest) => {
    const choice =
      request.action === "launch" ? (request.profileIndex ?? request.profileSide) : undefined;
    const picker = choice === undefined ? undefined : backends.daily.pickerTarget(choice);
    return {
      choice,
      picker,
      revalidate() {
        if (choice !== undefined && !picker) throw new DesktopToolError("computer_stopped");
      },
      async run(signal: AbortSignal, authorization: { launchPlan?: DailyLaunchPlan }) {
        await authorization.launchPlan?.revalidate();
        return backends.daily.call(request, signal, authorization);
      },
    };
  });
  const authorize = vi.fn<AuthorizeComputerAction>().mockResolvedValue(undefined);
  const resolveDriver = vi.fn(async (): Promise<string> => {
    throw new Error("This test must not acquire a driver.");
  });
  const turn = createComputerTurn({
    runtime: {
      resolveDriver,
      exclusive,
      readChromeProfile,
      waitForForegroundIdle,
    },
    direct: (_, signal, run) => run(authorize, signal),
  });
  const controller = new AbortController();
  const call = (request: DesktopToolRequest) => turn.step(request, controller.signal);
  return { turn, call, controller, authorize, resolveDriver };
}

test("a queued native request supplies its window to the scheduler and owner cancellation blocks approval and dispatch", async () => {
  const release = Promise.withResolvers<void>();
  const exclusive = vi.fn<ComputerRuntime["exclusive"]>(async (signal, run) => {
    await release.promise;
    signal.throwIfAborted();
    await run(signal);
  });
  const { turn, call, authorize } = setup(undefined, exclusive);
  backends.native.backgroundWindow.mockReturnValue("14:23");
  const pending = call({ ...native, arguments: { action: "capture", pid: 14, window_id: 23 } });
  const stopped = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(exclusive).toHaveBeenCalledWith(expect.any(AbortSignal), expect.any(Function), "14:23");
  expect(authorize).not.toHaveBeenCalled();
  turn.close();
  release.resolve();
  await stopped;
  expect(authorize).not.toHaveBeenCalled();
  expect(backends.native.call).not.toHaveBeenCalled();
});

test("the first navigation and reads share a bounded approval; native and daily tools share its turn", async () => {
  const { call, turn, authorize } = setup();
  const request = structuredClone(web);
  authorize.mockImplementationOnce(async (details) => {
    expect(details.command).toContain("page_info");
    expect(details.approval).toMatchObject({
      scopes: ["once"],
      capabilities: ["launch", "navigate", "read"],
      target: expect.stringContaining("https://example.test"),
    });
    request.arguments = { code: "changed" };
  });
  expect(prepareDesktopToolSpecs(computerToolSpecs).map(({ name }) => name)).toEqual([
    "computer_use",
    "browser_exec",
  ]);
  expect(backends.createBrowser).not.toHaveBeenCalled();
  expect(backends.createDailyBrowser).not.toHaveBeenCalled();
  expect((await call(request)).text).toBe("page");
  expect(backends.browser.execute).toHaveBeenCalledExactlyOnceWith({
    session: settings.session,
    headed: undefined,
    profile: undefined,
    actions: initialActions,
  });
  expect(backends.createDailyBrowser).not.toHaveBeenCalled();
  expect((await call(native)).text).toBe("window");
  expect((await call(daily)).text).toBe("daily");
  expect(backends.daily.call.mock.calls[0]?.[0]).toEqual(daily.arguments.actions[0]);
  await expect(
    call({ ...web, name: "browser_step", arguments: { surface: "chrome" } }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  await call(userBrowser({ action: "discover" }));
  await call(web);
  expect(backends.createBrowser).toHaveBeenCalledOnce();
  expect(backends.createDailyBrowser).toHaveBeenCalledOnce();
  turn.close();
  turn.close();
  expect(backends.browser.close).toHaveBeenCalledOnce();
  expect(backends.daily.close).toHaveBeenCalledOnce();
  expect(backends.native.close).toHaveBeenCalledOnce();
});

test.each(["cancel", "deny"])(
  "%s while approval is pending never reaches Chrome execution",
  async (kind) => {
    const { call, controller, authorize } = setup();
    const gate = Promise.withResolvers<void>();
    authorize.mockImplementationOnce(() => gate.promise);
    const markDispatched = vi.fn();
    const releaseDispatchTracking = vi.fn();
    const enableDispatchTracking = vi.fn(() => releaseDispatchTracking);
    const request = { ...web, markDispatched, enableDispatchTracking };
    const pending = call(request);
    await expect(call(native)).rejects.toMatchObject({ code: "busy" });
    if (kind === "cancel") {
      controller.abort();
      gate.resolve();
    } else gate.reject(new DesktopToolError("declined"));
    await expect(pending).rejects.toBeDefined();
    await expect(call(native)).rejects.toBeDefined();
    expect(backends.native.call).not.toHaveBeenCalled();
    expect(backends.browser.execute).not.toHaveBeenCalled();
    expect(markDispatched).not.toHaveBeenCalled();
    expect(enableDispatchTracking).toHaveBeenCalledOnce();
    expect(releaseDispatchTracking).not.toHaveBeenCalled();
  },
);

test("forwards the browser dispatch marker only after approval and only once per tool call", async () => {
  const { call, authorize, turn } = setup();
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const markDispatched = vi.fn();
  authorize.mockImplementationOnce(() => {
    started.resolve();
    return gate.promise;
  });
  backends.browser.call.mockImplementationOnce(
    async (_args, signal: AbortSignal, approval: BrowserApprovals) => {
      await approval.launch(settings, initialActions, "https://example.test", signal);
      approval.markDispatched?.();
      approval.markDispatched?.();
      return new ComputerObservation("page");
    },
  );
  const request = { ...web, markDispatched };
  try {
    const pending = call(request);
    await started.promise;
    expect(markDispatched).not.toHaveBeenCalled();
    gate.resolve();
    await pending;
    expect(markDispatched).toHaveBeenCalledOnce();
  } finally {
    turn.close();
  }
});

test("an ordinary native launch opts in before approval without claiming a dispatch on cancellation", async () => {
  const { call, controller, authorize } = setup();
  const gate = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const enableDispatchTracking = vi.fn();
  const markDispatched = vi.fn();
  authorize.mockImplementationOnce(() => {
    expect(enableDispatchTracking).toHaveBeenCalledOnce();
    waiting.resolve();
    return gate.promise;
  });
  const pending = call({
    ...native,
    arguments: { action: "launch_app", app: "Calculator" },
    enableDispatchTracking,
    markDispatched,
  });
  const stopped = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await waiting.promise;
  expect(markDispatched).not.toHaveBeenCalled();
  controller.abort();
  gate.resolve();
  await stopped;
  expect(markDispatched).not.toHaveBeenCalled();
  expect(backends.native.call).not.toHaveBeenCalled();
});

test("native input without an active capture returns a refusal before approval or driver acquisition", async () => {
  const real = await vi.importActual<typeof import("@host/tools/computer/nativeSession.ts")>(
    "@host/tools/computer/nativeSession.ts",
  );
  const { call, authorize, resolveDriver, turn } = setup();
  backends.createNative.mockImplementation(real.createNativeSession);
  try {
    const result = await call({ ...native, arguments: { action: "type", text: "draft" } });
    expect(JSON.parse(result.text)).toMatchObject({
      action: "type",
      code: "input_target_required",
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
    await expect(call(web)).resolves.toMatchObject({ text: "page" });
    expect(authorize).toHaveBeenCalledOnce();
  } finally {
    turn.close();
  }
});

test("Windows drag refusal, separate foreground approval and idle recheck are enforced end to end", async () => {
  const real = await vi.importActual<typeof import("@host/tools/computer/nativeSession.ts")>(
    "@host/tools/computer/nativeSession.ts",
  );
  const target = { pid: 11, window_id: 21 };
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=";
  const window = { ...target, app_name: "fixture.exe", title: "Fixture" };
  const capture = { ...target, action: "capture", mode: "vision" };
  const drag = { ...target, action: "drag", from_coordinate: [1, 2], to_coordinate: [3, 4] };
  const foreground = { ...drag, delivery_mode: "foreground", bring_to_front: true };
  const raise = { ...target, action: "focus_app", app: "fixture.exe", raise_window: true };
  const exclusive = vi.fn<ComputerRuntime["exclusive"]>((signal, run) => run(signal));
  const idle = vi.fn<NonNullable<ComputerRuntime["waitForForegroundIdle"]>>();
  const { call, authorize, resolveDriver, turn } = setup(undefined, exclusive, idle);
  let context = "fixture";
  const tool = vi.fn<ReturnType<typeof connectNativeTransport>["tool"]>(
    async (name, _args, signal, dispatch) => {
      signal.throwIfAborted();
      dispatch?.();
      const content =
        name === "list_windows"
          ? { windows: [window] }
          : name === "get_window_state"
            ? { ...target, screenshot_base64: png }
            : { effect: "confirmed" };
      return parseNativeToolReply({
        jsonrpc: "2.0",
        id: 1,
        result: { structuredContent: content },
      });
    },
  );
  vi.mocked(connectNativeTransport).mockReturnValue({
    tool,
    ready: async () => {},
    moveOverlay: vi.fn(async () => {}),
    close: vi.fn(),
  });
  resolveDriver.mockResolvedValue(resolve("fixture/cua-driver.exe"));
  backends.createNative.mockImplementation((options) =>
    real.createNativeSession({
      ...options,
      verifyWindow: async () => ({
        instance: "11:21",
        context,
        label: "fixture.exe",
        reusable: true,
        geometry: "fixture-geometry",
      }),
    }),
  );
  authorize.mockImplementation(async (details) => {
    await details.revalidate?.();
    return () => {};
  });
  const perform = async (args: Record<string, unknown>) =>
    JSON.parse((await call({ ...native, arguments: args })).text);
  const mutations = () =>
    tool.mock.calls.filter(([name]) => ["drag", "click", "bring_to_front"].includes(name));
  try {
    await perform(capture);
    authorize.mockClear();
    await expect(perform(drag)).resolves.toMatchObject({
      code: "background_unavailable",
      dispatched: false,
    });
    const strict = await perform({ ...drag, delivery_mode: "background" });
    expect(JSON.stringify(strict)).not.toContain("foreground");
    expect(authorize).not.toHaveBeenCalled();
    expect(idle).not.toHaveBeenCalled();
    expect(mutations()).toEqual([]);

    const defaultClick = await perform({ ...target, action: "click", coordinate: [1, 2] });
    expect(defaultClick).toMatchObject({ ok: true });
    expect(defaultClick.requested_delivery_mode).toBe("background");
    expect(mutations()).toEqual([
      [
        "click",
        expect.objectContaining({ ...target, delivery_mode: "background" }),
        expect.any(AbortSignal),
        expect.any(Function),
      ],
    ]);
    expect(idle).not.toHaveBeenCalled();
    expect(exclusive.mock.calls.at(-1)?.[2]).toBe("11:21");
    await perform(capture);
    authorize.mockClear();
    idle.mockImplementationOnce(async () => {
      expect(authorize).toHaveBeenCalledOnce();
      return false;
    });
    await expect(perform(foreground)).resolves.toMatchObject({
      code: "foreground_busy",
      dispatched: false,
    });
    expect(mutations()).toHaveLength(1);
    expect(exclusive.mock.calls.at(-1)?.[2]).toBeUndefined();
    expect(authorize.mock.calls[0]?.[0]).toMatchObject({
      approval: { capabilities: ["submit", "focus"] },
    });

    idle.mockResolvedValueOnce(false);
    await expect(perform(raise)).resolves.toMatchObject({
      code: "foreground_busy",
      dispatched: false,
    });
    expect(mutations()).toHaveLength(1);
    await perform(capture);
    idle.mockImplementationOnce(async () => {
      context = "a different document";
      return true;
    });
    await expect(perform(foreground)).rejects.toMatchObject({ code: "changed" });
    expect(mutations()).toHaveLength(1);

    await perform(capture);
    idle.mockResolvedValueOnce(true);
    await expect(perform(foreground)).resolves.toMatchObject({ ok: true });
    expect(mutations().map(([name]) => name)).toEqual(["click", "bring_to_front", "drag"]);
  } finally {
    turn.close();
  }
});

test("a saved native plan requests approval for expanded steps and cannot dispatch on another window", async () => {
  const real = await vi.importActual<typeof import("@host/tools/computer/nativeSession.ts")>(
    "@host/tools/computer/nativeSession.ts",
  );
  const { call, authorize, resolveDriver, turn } = setup();
  const first = { pid: 11, window_id: 21 };
  const second = { pid: 11, window_id: 22 };
  const windows = [first, second].map((window) => ({
    ...window,
    app_name: "fixture.exe",
    title: `Window ${window.window_id}`,
  }));
  let revision = 0;
  const tool = vi.fn<ReturnType<typeof connectNativeTransport>["tool"]>(
    async (name, args, signal, dispatch) => {
      signal.throwIfAborted();
      dispatch?.();
      const content =
        name === "list_windows"
          ? { windows }
          : name === "get_window_state"
            ? {
                pid: args.pid,
                window_id: args.window_id,
                ui_tree_revision: ++revision,
                elements: [
                  {
                    element_index: 1,
                    element_token: `frame-${revision}:1`,
                    label: "Continue",
                    role: "button",
                  },
                ],
              }
            : { effect: "confirmed" };
      return parseNativeToolReply({
        jsonrpc: "2.0",
        id: 1,
        result: { structuredContent: content },
      });
    },
  );
  vi.mocked(connectNativeTransport).mockReturnValue({
    tool,
    ready: async () => {},
    moveOverlay: vi.fn(async () => {}),
    close: vi.fn(),
  });
  resolveDriver.mockResolvedValue(resolve("fixture/cua-driver.exe"));
  backends.createNative.mockImplementation((options) =>
    real.createNativeSession({
      ...options,
      verifyWindow: async (pid, hwnd) => ({
        instance: `${pid}:${hwnd}`,
        context: "fixture",
        label: "fixture.exe",
        reusable: true,
      }),
    }),
  );
  authorize.mockImplementation(async (details) => {
    await details.revalidate?.();
    return () => {};
  });
  const steps = [
    { action: "scroll", direction: "down" },
    { action: "click", selector: { label: "Continue", role: "button" } },
  ];
  const plan = { action: "sequence", plan_id: "continue-plan", delivery_mode: "background" };
  async function perform(args: Record<string, unknown>) {
    return JSON.parse((await call({ ...native, arguments: args })).text);
  }
  const inputCalls = () => tool.mock.calls.filter(([name]) => ["scroll", "click"].includes(name));
  try {
    await perform({ action: "capture", mode: "ax", ...first });
    await expect(perform({ ...plan, ...first, steps })).resolves.toMatchObject({
      ok: true,
      plan_saved: true,
    });
    authorize.mockClear();
    await expect(perform({ ...plan, ...first })).resolves.toMatchObject({ ok: true, completed: 2 });
    expect(authorize).toHaveBeenCalledOnce();
    const approval = authorize.mock.calls[0]![0];
    expect(JSON.parse(approval.command)).toEqual({ ...plan, ...first, steps });
    expect(approval).toMatchObject({
      oneShot: true,
      computerTarget: { id: "11:21" },
      approval: { capabilities: ["navigate", "submit", "read"], scopes: ["once"] },
    });
    expect(inputCalls().map(([name]) => name)).toEqual(["scroll", "click", "scroll", "click"]);

    await perform({ action: "capture", mode: "ax", ...second });
    authorize.mockClear();
    await expect(perform({ ...plan, ...second })).resolves.toMatchObject({
      ok: false,
      code: "plan_target_changed",
    });
    expect(inputCalls().map(([, args]) => args.window_id)).toEqual([21, 21, 21, 21]);
  } finally {
    turn.close();
  }
});

test("an unverified exact native window stops before approval or driver acquisition", async () => {
  const real = await vi.importActual<typeof import("@host/tools/computer/nativeSession.ts")>(
    "@host/tools/computer/nativeSession.ts",
  );
  const { call, authorize, resolveDriver, turn } = setup();
  const verifyWindow = vi.fn().mockResolvedValue(undefined);
  backends.createNative.mockImplementation((options) =>
    real.createNativeSession({ ...options, verifyWindow }),
  );
  try {
    await expect(
      call({ ...native, arguments: { action: "capture", mode: "ax", pid: 1, window_id: 2 } }),
    ).rejects.toMatchObject({
      code: "changed",
      message: "The target changed.",
    });
    expect(verifyWindow).toHaveBeenCalledExactlyOnceWith(1, 2);
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
  } finally {
    turn.close();
  }
});

test("initial computer validation returns fixed binding facts before scheduling or driver access", async () => {
  const exclusive = vi.fn<ComputerRuntime["exclusive"]>((signal, run) => run(signal));
  const { call, turn, authorize, resolveDriver, controller } = setup(undefined, exclusive);
  const tools = createDesktopToolTurn(
    web.threadId,
    new Set([web.name, native.name]),
    (request, signal) => turn.step(request, signal),
  );
  tools.bind(web.turnId);
  const page_id = "c".repeat(32);
  const window_title = "private caption";
  const extract = [{ action: "extract", page_id }];
  const browserFact =
    'Chrome extension requests require top-level profile="user" and target="extension". A page_id does not grant access. No browser action was dispatched. Do not switch profiles or routes after a refusal.';
  const nativeFact =
    "Capture does not accept window_title or raise_window. Capture cannot bring a window to the front (bring_to_front=true). To find a specific window, list_windows can filter by title and return a matching pid and window_id. Only focus_app accepts raise_window. No capture was dispatched.";
  const generic = "Desktop tool arguments are invalid.";
  const cases = [
    [web, { actions: extract }, browserFact],
    [web, { profile: "user", actions: extract }, browserFact],
    [web, { target: "extension", actions: extract }, browserFact],
    [web, { target: "extension", profile: "saved", actions: extract }, browserFact],
    [
      web,
      { target: "extension", profile: "user", actions: [{ ...extract[0], page_id: "bad" }] },
      generic,
    ],
    [native, { action: "capture", window_title }, nativeFact],
    [native, { action: "capture", raise_window: false }, nativeFact],
    [native, { action: "capture", raise_window: true }, nativeFact],
    [native, { action: "capture", bring_to_front: true, delivery_mode: "foreground" }, nativeFact],
    [native, { action: "click", window_title }, generic],
  ] as const;
  try {
    for (const [index, [request, args, text]] of cases.entries()) {
      await expect(call({ ...request, arguments: args })).rejects.toMatchObject({
        code: "invalid_arguments",
      });
      const result = await tools.request(
        { ...request, tool: request.name, arguments: args, callId: `binding-${index}` },
        controller.signal,
      );
      expect(result).toEqual({ success: false, contentItems: [{ type: "inputText", text }] });
      expect(result.contentItems[0].text).not.toContain(page_id);
      expect(result.contentItems[0].text).not.toContain(window_title);
    }
    expect(exclusive).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
    expect(backends.createNative).not.toHaveBeenCalled();
    expect(backends.createBrowser).not.toHaveBeenCalled();
    expect(backends.createDailyBrowser).not.toHaveBeenCalled();
    expect((await call(native)).text).toBe("window");
    expect(backends.native.prepare).toHaveBeenCalledExactlyOnceWith(native.arguments);

    backends.native.call.mockClear();
    backends.native.prepare.mockReturnValueOnce({ action: "capture", window_title });
    await expect(call(native)).rejects.toMatchObject({
      code: "invalid_arguments",
      message: generic,
    });
    expect(backends.native.call).not.toHaveBeenCalled();
  } finally {
    tools.close();
    turn.close();
  }
});

test("invalid requests fail before approval; native launch, shared metadata and browser writes stay scoped", async () => {
  const { call, authorize, turn } = setup();
  await expect(call({ ...web, arguments: { code: "page_info()" } })).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  await expect(
    call({ ...native, arguments: { action: "launch_app", app: "C:/random.exe" } }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  const dailyLookup = { action: "discover" };
  for (const arguments_ of [
    { daily: dailyLookup },
    { profile: "user", actions: [null] },
    { profile: "user", actions: [{ ...dailyLookup, profileSide: "left" }] },
    { profile: "user", actions: [dailyLookup, { action: "page_info" }] },
    { profile: "user", actions: [dailyLookup], session: "A" },
    { profile: "user", actions: [dailyLookup], headed: false },
    { profile: "user", actions: [{ action: "click", selector: "button" }] },
    {
      profile: "user",
      actions: [{ action: "open_url", pid: 1, window_id: 2, url: "https://example.test/" }],
    },
    { profile: "fresh", actions: [dailyLookup] },
    dailyLookup,
  ]) {
    await expect(call({ ...web, arguments: arguments_ })).rejects.toMatchObject({
      code: "invalid_arguments",
    });
  }
  await expect(
    call({ ...web, name: "daily_browser", arguments: dailyLookup }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect(backends.createBrowser).not.toHaveBeenCalled();
  expect(backends.createDailyBrowser).not.toHaveBeenCalled();
  await expect(
    call({ ...native, arguments: { action: "ask", question: "Which app?" } }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(backends.native.call).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
  await call({ ...native, arguments: { action: "launch_app", app: "Character Map" } });
  expect(authorize.mock.calls[0]?.[0].approval).toMatchObject({
    target: "Windows · Character Map",
    scopes: ["once"],
    capabilities: ["launch", "discover-apps"],
  });
  backends.daily.call.mockImplementationOnce(async (_args, _signal, { authorizeShared }) => {
    await authorizeShared({ id: "tab-id", label: "https://shared.test" });
    return new ComputerObservation("metadata");
  });
  await call(userBrowser({ action: "shared_metadata" }));
  expect(authorize.mock.calls[1]?.[0].approval).toMatchObject({
    target: "Chrome · 本机用户资料 · https://shared.test",
    capabilities: ["read"],
  });
  const revalidate = vi.fn().mockResolvedValue(undefined);
  backends.browser.call.mockImplementationOnce(
    async (_args, signal: AbortSignal, approval: BrowserApprovals) => {
      const binding = {
        target: { id: "tab", contextId: "https://example.test", label: "https://example.test" },
        revalidate,
      };
      await approval.action(
        settings,
        [{ action: "extract", offset: 0, limit: 100 }, { action: "capture_screenshot" }],
        binding,
        signal,
      );
      await approval.action(settings, [{ action: "click", selector: "button" }], binding, signal);
      await approval.action(settings, [{ action: "select_tab", tab_id: "tab" }], binding, signal);
      await approval.action(
        settings,
        [{ action: "goto_url", url: "https://example.test/exact?q=1#kept" }],
        binding,
        signal,
      );
      await approval.action(
        settings,
        [{ action: "js", expression: "document.title" }],
        binding,
        signal,
      );
      await approval.action(settings, [{ action: "dialog_info" }], binding, signal);
      await approval.action(
        settings,
        [{ action: "handle_dialog", tab_id: "tab", dialog_id: "dialog", accept: false }],
        binding,
        signal,
      );
      return new ComputerObservation("page");
    },
  );
  await call(web);
  expect(authorize.mock.calls[2]?.[0]).toMatchObject({
    approval: { scopes: ["once", "task"], capabilities: ["read", "screenshot"] },
    computerTarget: { contextId: "https://example.test" },
    revalidate,
  });
  expect(authorize.mock.calls[3]?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["submit"] },
  });
  expect(authorize.mock.calls[4]?.[0].approval).toMatchObject({
    scopes: ["once", "task"],
    capabilities: ["navigate"],
  });
  expect(authorize.mock.calls[5]?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["navigate"] },
    command: expect.stringContaining("https://example.test/exact?q=1#kept"),
  });
  expect(authorize.mock.calls[6]?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["read", "submit"] },
  });
  expect(authorize.mock.calls[7]?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["read"] },
    computerTarget: { id: "tab" },
    revalidate,
  });
  expect(authorize.mock.calls[8]?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["submit"] },
    computerTarget: { id: "tab" },
    revalidate,
  });
  turn.close();
});

test.each([
  {
    side: "left",
    target: "Chrome · 本机用户资料 · 左侧个人资料 · PID 9 · HWND 99",
    purpose: "在已核验的本机 Chrome 资料选择器中选择左侧个人资料。",
  },
  {
    side: "right",
    target: "Chrome · 本机用户资料 · 右侧个人资料 · PID 9 · HWND 99",
    purpose: "在已核验的本机 Chrome 资料选择器中选择右侧个人资料。",
  },
  {
    side: undefined,
    target: "Chrome · 本机用户资料",
    purpose: "启动本机 Chrome；如果出现资料选择器，将报告可选资料。",
  },
])(
  "shows the proposed profile ($side) and executes exactly what was approved",
  async ({ side, target, purpose }) => {
    const { call, authorize } = setup();
    if (side) backends.daily.pickerTarget.mockReturnValue({ pid: 9, window_id: 99 });
    const args = { action: "launch", ...(side && { profileSide: side }) };
    const request = userBrowser({ ...args });
    const gate = Promise.withResolvers<void>();
    authorize.mockImplementationOnce(() => gate.promise);
    const result = call(request);
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce());
    expect(backends.daily.call).not.toHaveBeenCalled();
    expect(authorize.mock.calls[0]?.[0]).toMatchObject({
      oneShot: true,
      approval: { target, purpose, scopes: ["once"] },
    });
    expect(JSON.parse(authorize.mock.calls[0]![0].command)).toEqual(args);
    request.arguments.actions[0]!.profileSide = side === "right" ? "left" : "right";
    gate.resolve();
    await result;
    expect(backends.daily.call.mock.calls[0]?.[0]).toEqual(args);
  },
);

test("a configured Chrome profile is pinned before approval and passed to launch", async () => {
  const { call, authorize } = setup(async () => "last-used");
  vi.mocked(resolveDailyChromeProfile).mockResolvedValue({
    id: "Profile 3",
    name: "Work",
    recent: true,
  });
  await call(daily);
  expect(authorize.mock.calls[0]?.[0].approval).toMatchObject({
    target: "Chrome · 本机用户资料 · Profile 3 · Work",
    scopes: ["once"],
  });
  expect(backends.daily.call.mock.calls[0]?.[2].launchPlan.profile).toEqual({
    id: "Profile 3",
    name: "Work",
  });
});

test.each(["changed preference", "changed last-used profile", "missing profile"])(
  "%s after approval does not dispatch Chrome",
  async (change) => {
    let profileSetting = "last-used";
    const { call, authorize } = setup(async () => profileSetting);
    const resolver = vi.mocked(resolveDailyChromeProfile);
    resolver.mockResolvedValue({ id: "Default", name: "Personal", recent: true });
    authorize.mockImplementationOnce(async () => {
      if (change === "changed preference") profileSetting = "";
      else if (change === "changed last-used profile")
        resolver.mockResolvedValue({ id: "Profile 3", name: "Work", recent: true });
      else resolver.mockResolvedValue(undefined);
    });
    await expect(call(daily)).rejects.toMatchObject({ code: "daily_chrome_profile_changed" });
    expect(authorize).toHaveBeenCalledOnce();
    expect(backends.daily.call).not.toHaveBeenCalled();
  },
);

test("a missing configured profile or conflicting picker selector fails before approval", async () => {
  const { call, authorize } = setup(async () => "Profile 3");
  vi.mocked(resolveDailyChromeProfile).mockImplementationOnce(async () => {
    expect(backends.daily.preflight).toHaveBeenCalledOnce();
    return undefined;
  });
  await expect(call(daily)).rejects.toMatchObject({ code: "daily_chrome_profile_unavailable" });
  for (const selection of [{ profileSide: "left" }, { profileIndex: 2 }])
    await expect(
      call(userBrowser({ ...daily.arguments.actions[0], ...selection })),
    ).rejects.toMatchObject({ code: "daily_chrome_picker_profile_conflict" });
  expect(authorize).not.toHaveBeenCalled();
  expect(backends.daily.call).not.toHaveBeenCalled();
});

test("the numbered picker approval identifies the observed window and candidate", async () => {
  const { call, authorize } = setup();
  const args = { action: "launch", profileIndex: 2 };
  const request = userBrowser({ ...args });
  await expect(call(request)).rejects.toMatchObject({ code: "computer_stopped" });
  expect(authorize).not.toHaveBeenCalled();
  backends.daily.pickerTarget.mockReturnValueOnce({ pid: 9, window_id: 99 });
  await call(request);
  expect(backends.daily.pickerTarget).toHaveBeenLastCalledWith(2);
  expect(authorize.mock.calls[0]?.[0]).toMatchObject({
    oneShot: true,
    approval: {
      target: "Chrome · 本机用户资料 · 第 2 项个人资料 · PID 9 · HWND 99",
      scopes: ["once"],
    },
  });
  expect(backends.daily.call.mock.calls[0]?.[0]).toEqual(args);
});

test("declining a daily Chrome profile closes access to all computer tools for the turn", async () => {
  const { call, authorize } = setup();
  backends.daily.call.mockRejectedValueOnce(new DesktopToolError("declined"));
  await expect(call(daily)).rejects.toMatchObject({ code: "declined" });
  for (const request of [web, native, daily])
    await expect(call(request)).rejects.toMatchObject({ code: "not_allowed" });
  expect(authorize).toHaveBeenCalledOnce();
  expect(backends.daily.call).toHaveBeenCalledOnce();
  expect(backends.native.call).not.toHaveBeenCalled();
  expect(backends.browser.call).not.toHaveBeenCalled();
});

test("user profile navigation and page read require an observed window before approval", async () => {
  const real = await vi.importActual<typeof import("@host/tools/browser/userProfile/session.ts")>(
    "@host/tools/browser/userProfile/session.ts",
  );
  const { call, authorize, resolveDriver, turn } = setup();
  backends.createDailyBrowser.mockImplementation(real.createDailyBrowser);
  try {
    for (const action of [
      { action: "goto_url", url: "https://example.test/wanted" },
      { action: "page_info" },
    ]) {
      await expect(call(userBrowser({ ...action, pid: 1, window_id: 2 }))).rejects.toMatchObject({
        code: "computer_stopped",
      });
    }
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
  } finally {
    turn.close();
  }
});

test("daily navigation validates HTTPS and asks once with the complete URL before executing it", async () => {
  const prefix = "https://example.test/wanted?q=";
  const suffix = "#section";
  const exactUrl = prefix + "x".repeat(500 - prefix.length - suffix.length) + suffix;
  const { call, authorize } = setup();
  function navigate(url: string) {
    return call(userBrowser({ action: "goto_url", pid: 1, window_id: 2, url }));
  }
  await expect(navigate("http://example.test/")).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  await expect(navigate(exactUrl + "x")).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(authorize).not.toHaveBeenCalled();
  const gate = Promise.withResolvers<void>();
  authorize.mockImplementationOnce(() => gate.promise);
  const result = navigate(exactUrl);
  expect(backends.daily.call).not.toHaveBeenCalled();
  expect(authorize.mock.calls[0]?.[0]).toMatchObject({
    oneShot: true,
    approval: {
      capabilities: ["navigate", "focus", "read"],
      scopes: ["once"],
      target: "Chrome · 本机用户资料 · PID 1 · HWND 2 · https://example.test",
      purpose: `打开网址：${exactUrl}。优先在后台提交；只有明确拒绝时才等待桌面输入空闲并在前台提交。`,
    },
    command: expect.stringContaining(exactUrl),
  });
  expect(JSON.parse(authorize.mock.calls[0]![0].command)).toEqual({
    action: "goto_url",
    pid: 1,
    window_id: 2,
    url: exactUrl,
  });
  gate.resolve();
  await expect(result).resolves.toMatchObject({ text: "daily" });
  expect(backends.daily.call.mock.calls[0]?.[0]).toEqual({
    action: "open_url",
    pid: 1,
    window_id: 2,
    url: exactUrl,
  });
});

test("native typing and setting a value are drafts, but multiline or Enter input stays submission-scoped", async () => {
  const { call, turn, authorize } = setup();
  for (const args of [
    { action: "type", text: "Draft", capability: "draft" },
    { action: "set_value", element: 1, value: "Draft", capability: "draft" },
    { action: "type", text: "Draft\n", capability: "submit" },
    { action: "key", keys: "return", capability: "submit" },
  ]) {
    const { capability, ...arguments_ } = args;
    await call({ ...native, arguments: arguments_ });
    expect(authorize.mock.lastCall?.[0].approval).toMatchObject({
      capabilities: [capability],
      scopes: ["once"],
    });
  }
  turn.close();
});

test("offers a session only for a backend discovery scope or verified native window", async () => {
  const { call, authorize, turn } = setup();
  backends.daily.discoveryScope.mockReturnValueOnce("ordinary Chrome discovery");
  await call(userBrowser({ action: "discover" }));
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    sessionBinding: { kind: "discovery", scope: "ordinary Chrome discovery" },
    approval: {
      scopes: ["once", "session"],
      capabilities: ["discover-titles"],
      purpose: expect.stringContaining("资料菜单中的登录状态"),
    },
  });
  await call(userBrowser({ action: "discover", pid: 7, window_id: 23 }));
  expect(backends.daily.discoveryScope).toHaveBeenCalledTimes(1);
  expect(authorize.mock.lastCall?.[0]).not.toHaveProperty("sessionBinding");
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    oneShot: true,
    approval: {
      scopes: ["once"],
      target: "Chrome · 本机用户资料 · PID 7 · HWND 23",
      capabilities: ["discover-titles"],
      purpose: expect.stringContaining("仅复核这个本机 Chrome 窗口"),
    },
  });
  backends.native.discoveryScope.mockReturnValueOnce("filtered native discovery");
  await call({ ...native, arguments: { action: "list_windows", app: "Music" } });
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    sessionBinding: { kind: "discovery", scope: "filtered native discovery" },
    approval: { scopes: ["once", "session"], capabilities: ["discover-titles"] },
  });
  await call(userBrowser({ action: "launch" }));
  expect(authorize.mock.lastCall?.[0]).not.toHaveProperty("sessionBinding");
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["launch", "discover-titles"] },
  });
  await call({ ...native, arguments: { action: "launch_app", app: "Music" } });
  expect(authorize.mock.lastCall?.[0]).not.toHaveProperty("sessionBinding");
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["launch", "discover-apps"] },
  });

  await call(native);
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], target: "Windows 桌面" },
  });
  const binding = {
    target: { id: "observed window", contextId: "track", label: "Music · HWND 2" },
    revalidate: vi.fn().mockResolvedValue(undefined),
    sessionScope: "host window instance and track",
    pin: { pid: 1, window_id: 2 },
  };
  backends.native.approvalBinding.mockReturnValue(binding);
  await call(native);
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    computerTarget: binding.target,
    revalidate: binding.revalidate,
    sessionBinding: { kind: "target", scope: binding.sessionScope },
    approval: {
      scopes: ["once", "task", "session"],
      target: binding.target.label,
      capabilities: ["read"],
    },
  });
  expect(backends.native.call.mock.lastCall?.[2]).toBe(binding);
  await call({ ...native, arguments: { action: "scroll", direction: "down" } });
  expect(authorize.mock.lastCall?.[0]).not.toHaveProperty("sessionBinding");
  expect(authorize.mock.lastCall?.[0].approval).toMatchObject({
    scopes: ["once", "task"],
    capabilities: ["navigate"],
  });
  await call({ ...native, arguments: { action: "type", text: "hello", capture_after: true } });
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    sessionBinding: { kind: "target", scope: binding.sessionScope },
    approval: { capabilities: ["draft", "read", "screenshot"] },
  });
  await call({ ...native, arguments: { action: "focus_app", app: "Music", raise_window: true } });
  expect(authorize.mock.lastCall?.[0].approval.capabilities).toEqual(["read", "focus"]);
  await call({ ...native, arguments: { action: "type", text: "hello" } });
  expect(authorize.mock.lastCall?.[0]).toMatchObject({
    oneShot: true,
    approval: { scopes: ["once"], capabilities: ["draft"], target: binding.target.label },
  });
  turn.close();
});

test("daily visual reads can reuse only their exact page and a click keeps a separate submit approval", async () => {
  const { turn, call, authorize } = setup();
  try {
    await call(daily);
    const pin = { pid: 100, window_id: 200 };
    const page = {
      state: "confirmed" as const,
      generation: "page-1",
      instance: "window-instance",
      url: "https://example.test/watch?v=1",
      revalidate: vi.fn(),
    };
    backends.daily.dailyVisualPage.mockReturnValue(page);
    const binding = {
      target: { id: page.instance, contextId: page.generation, label: "Chrome example.test" },
      daily: page,
      pin,
      revalidate: vi.fn(),
    };
    backends.native.approvalBinding.mockReturnValue(binding);
    for (const mode of ["ax", "vision", "som"]) {
      await call({ ...native, arguments: { action: "capture", mode, ...pin } });
      expect(authorize.mock.lastCall?.[0]).toMatchObject({
        taskKey: JSON.stringify(["thread", "turn", page.generation]),
        computerTarget: binding.target,
        revalidate: binding.revalidate,
        approval: {
          capabilities: mode === "ax" ? ["read"] : expect.arrayContaining(["read", "screenshot"]),
          scopes: ["once", "task"],
          purpose: `核对当前页面：${page.url}`,
        },
      });
    }
    expect(page.revalidate).not.toHaveBeenCalled();
    await call({ ...native, arguments: { action: "click", coordinate: [32, 21], ...pin } });
    expect(authorize.mock.lastCall?.[0]).toMatchObject({
      oneShot: true,
      approval: { scopes: ["once"], capabilities: ["read", "submit"] },
    });
    const ordinary = { ...binding, daily: undefined, target: { id: "ordinary", label: "Chrome" } };
    backends.native.approvalBinding.mockReturnValue(ordinary);
    await call({ ...native, arguments: { action: "capture", mode: "som", ...pin } });
    expect(authorize.mock.lastCall?.[0]).toMatchObject({
      oneShot: true,
      approval: { scopes: ["once"] },
    });
  } finally {
    turn.close();
  }
});

test("a user Chrome screenshot uses the approved exact native window and drops the image on page changes", async () => {
  const real = await vi.importActual<typeof import("@host/tools/computer/nativeSession.ts")>(
    "@host/tools/computer/nativeSession.ts",
  );
  const pin = { pid: 11, window_id: 21 };
  const window = { ...pin, app_name: "chrome.exe", title: "Fixture" };
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=";
  const request = userBrowser({ action: "capture_screenshot", ...pin });
  const exclusive = vi.fn<ComputerRuntime["exclusive"]>((signal, run) => run(signal));
  const { call, authorize, resolveDriver, turn } = setup(undefined, exclusive);
  let selected = "page-1";
  let actualSelected = selected;
  let switchDuringCapture = false;
  const page = {
    state: "confirmed" as const,
    generation: selected,
    instance: "chrome-instance",
    url: "https://example.test/watch?v=1",
    revalidate: vi.fn(async (_signal: AbortSignal, guard: () => void) => {
      guard();
      if (actualSelected !== page.generation) {
        selected = actualSelected;
        throw new DesktopToolError("computer_stopped");
      }
    }),
  };
  backends.daily.dailyVisualPage.mockImplementation((target) => {
    if (target.pid !== pin.pid || target.window_id !== pin.window_id) return;
    return selected === page.generation ? page : { state: "unverified" };
  });
  const tool = vi.fn<ReturnType<typeof connectNativeTransport>["tool"]>(
    async (name, _args, signal) => {
      signal.throwIfAborted();
      if (name !== "list_windows" && name !== "get_window_state")
        throw new Error(`Unexpected native tool: ${name}`);
      if (name === "get_window_state" && switchDuringCapture) actualSelected = "page-2";
      return parseNativeToolReply({
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent:
            name === "list_windows"
              ? { windows: [window] }
              : { ...pin, screenshot_base64: png, window_title: window.title },
        },
      });
    },
  );
  vi.mocked(connectNativeTransport).mockReturnValue({
    tool,
    ready: async () => {},
    moveOverlay: vi.fn(async () => {}),
    close: vi.fn(),
  });
  resolveDriver.mockResolvedValue(resolve("fixture/cua-driver.exe"));
  backends.createNative.mockImplementation((options) =>
    real.createNativeSession({
      ...options,
      verifyWindow: async () => ({
        instance: page.instance,
        context: "fixture",
        label: "chrome.exe",
        reusable: true,
        geometry: "fixture-geometry",
      }),
    }),
  );
  const approve = async (details: Parameters<AuthorizeComputerAction>[0]) => {
    await details.revalidate?.();
    return () => {};
  };
  authorize.mockImplementation(approve);
  try {
    await expect(call(request)).rejects.toMatchObject({
      code: "computer_screenshot_window_unverified",
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
    await call(daily);
    authorize.mockClear();
    await expect(
      call(userBrowser({ action: "capture_screenshot", ...pin, window_id: pin.window_id + 1 })),
    ).rejects.toMatchObject({ code: "computer_screenshot_window_unverified" });
    expect(authorize).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();

    const result = await call(request);
    expect(JSON.parse(result.text)).toMatchObject({
      action: "capture_screenshot",
      ...pin,
      mode: "vision",
      attached: true,
      elements: [],
    });
    expect(result.image).toMatch(/^data:image\/png;base64,/);
    expect(result.screen).toEqual({
      key: JSON.stringify(["native", page.instance, page.generation, "vision"]),
    });
    expect(exclusive.mock.lastCall?.[2]).toBe("11:21");
    expect(authorize.mock.lastCall?.[0]).toMatchObject({
      command: JSON.stringify(request.arguments, null, 2),
      taskKey: JSON.stringify(["thread", "turn", page.generation]),
      approval: { capabilities: ["read", "screenshot"], scopes: ["once", "task"] },
    });
    expect(page.revalidate).toHaveBeenCalledTimes(2);
    expect(tool.mock.calls.filter(([name]) => name === "get_window_state")).toEqual([
      [
        "get_window_state",
        {
          ...pin,
          include_screenshot: true,
          include_accessibility_tree: false,
          max_image_dimension: 1280,
        },
        expect.any(AbortSignal),
      ],
    ]);

    const deliver = createScreenDelivery(new AbortController().signal);
    const recipient = {
      ...request,
      computerRecipient: {
        id: "fixture-recipient",
        label: "Fixture",
        sessionId: "fixture-session",
      },
    };
    const firstFrame = deliver(result, recipient);
    expect(firstFrame.result.contentItems[1]?.imageUrl).toBe(result.image);
    expect(JSON.parse(firstFrame.result.contentItems[0].text)).toMatchObject({ attached: true });
    firstFrame.confirm?.();
    const sameFrame = deliver(await call(request), recipient);
    expect(sameFrame.result.contentItems).toHaveLength(1);
    expect(JSON.parse(sameFrame.result.contentItems[0].text)).toMatchObject({
      action: "capture_screenshot",
      attached: false,
      screen_unchanged: true,
    });

    tool.mockClear();
    authorize.mockImplementationOnce(async (details) => {
      const guard = await approve(details);
      selected = "page-2";
      return guard;
    });
    await expect(call(request)).rejects.toMatchObject({
      code: "computer_screenshot_window_changed",
    });
    expect(tool).not.toHaveBeenCalled();

    selected = page.generation;
    switchDuringCapture = true;
    page.revalidate.mockClear();
    const changed = await call(request);
    expect(page.revalidate).toHaveBeenCalledTimes(2);
    expect(changed.image).toBeUndefined();
    expect(JSON.parse(changed.text)).toMatchObject({
      action: "capture_screenshot",
      attached: false,
      ok: false,
      code: "daily_page_changed",
    });
    expect(tool.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(1);
  } finally {
    turn.close();
  }
});
