import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { createDesktopToolTurn } from "@host/codex/turns/desktopToolProtocol.ts";
import {
  DesktopToolError,
  desktopToolErrorMessage,
  MAX_COMPUTER_TEXT_BYTES,
} from "@host/platform/toolContract.ts";
import type { DailyVisualLookup, DailyVisualPage } from "@host/tools/browser/router.ts";
import * as nativeInput from "@host/tools/computer/nativeInput.ts";
import { probeCuaDriver } from "@host/platform/windows/cua/cuaDriverCapabilities.ts";
import { createNativeSession } from "@host/tools/computer/nativeSession.ts";
import {
  runSyntheticPenPath,
  type SyntheticPenGeometry,
  type WindowsPen,
} from "@host/platform/windows/input/syntheticPointer.ts";
import {
  createWindowDrag,
  type WindowDragMessages,
} from "@host/platform/windows/input/windowDrag.ts";
import { nativeActionPurpose, nativeCapabilities } from "@host/tools/computer/actionPolicy.ts";
import { validateNativeArguments } from "@host/tools/computer/nativeProtocol.ts";
import { matchNativeApp, nativeAppCatalog } from "@host/tools/computer/nativeLaunch.ts";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const signal = () => new AbortController().signal;

test("an invalid native request does not acquire the driver", async () => {
  const resolveDriver = vi.fn(async () => "unused");
  const native = createNativeSession({ resolveDriver });
  await expect(native.call({ action: "click", coordinate: [1] }, signal())).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  await expect(
    native.call({ action: "click", bring_to_front: true }, signal()),
  ).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  await expect(
    native.call(
      { action: "capture", mode: "ax", bring_to_front: true, delivery_mode: "foreground" },
      signal(),
    ),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(resolveDriver).not.toHaveBeenCalled();
});

test("capture with bring_to_front gets only the fixed initial validation detail", async () => {
  const args = {
    action: "capture",
    mode: "ax",
    bring_to_front: true,
    delivery_mode: "foreground",
    app: "private app fixture",
    pid: 384297,
    window_id: 539871,
  };
  expect(() => validateNativeArguments(args, "initial")).toThrow(
    expect.objectContaining({ code: "invalid_arguments", detail: "native_capture_fields" }),
  );
  expect(() => validateNativeArguments(args)).toThrow(
    expect.objectContaining({
      code: "invalid_arguments",
      message: "Desktop tool arguments are invalid.",
    }),
  );
  expect(() =>
    validateNativeArguments({ ...args, bring_to_front: false }, "initial"),
  ).not.toThrow();

  const dispatch = vi.fn();
  const session = createDesktopToolTurn("thread", new Set(["computer_use"]), async (request) => {
    validateNativeArguments(request.arguments as Args, "initial");
    return dispatch();
  });
  session.bind("turn");
  try {
    const result = await session.request(
      {
        threadId: "thread",
        turnId: "turn",
        callId: "capture-no-focus",
        tool: "computer_use",
        arguments: args,
      },
      signal(),
    );
    expect(result).toEqual({
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: desktopToolErrorMessage("invalid_arguments", "native_capture_fields"),
        },
      ],
    });
    expect(result.contentItems[0].text).toContain("bring_to_front=true");
    for (const privateValue of [args.app, args.pid, args.window_id])
      expect(result.contentItems[0].text).not.toContain(String(privateValue));
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    session.close();
  }
});

test("cancelled setup does not start the driver or allow a new call on the same bridge", async () => {
  const driver = Promise.withResolvers<string>();
  const native = createNativeSession({ resolveDriver: () => driver.promise });
  const stop = new AbortController();
  const pending = native.call({ action: "capture", mode: "vision" }, stop.signal);
  await expect(native.call({ action: "list_windows" }, signal())).rejects.toMatchObject({
    code: "busy",
  });
  const cancelled = expect(pending).rejects.toMatchObject({ code: "computer_stopped" });
  stop.abort();
  driver.resolve("unused");
  await cancelled;
  await expect(native.call({ action: "capture" }, signal())).rejects.toMatchObject({
    code: "computer_stopped",
  });
});

test("launch accepts installed app names, never model paths, URLs or command-line arguments", () => {
  expect(() => validateNativeArguments({ action: "launch_app", app: "Calculator" })).not.toThrow();
  for (const args of [
    { app: "C:\\Windows\\calc.exe" },
    { app: "https://example.test/" },
    { app: "Calculator", path: "C:\\Windows\\calc.exe" },
    { app: "Calculator", additional_arguments: ["file.txt"] },
    { app: "Calculator", pid: 1 },
    { app: "Calculator", app_id: "not-a-candidate" },
  ])
    expect(() => validateNativeArguments({ action: "launch_app", ...args })).toThrow();
});

test("the trusted catalog preserves duplicate registrations and rejects changed or unsafe routes", () => {
  const rows = [
    {
      name: "Example",
      kind: "desktop",
      bundle_id: "C:\\Apps\\One\\one.exe",
      launch_path: "C:\\Apps\\One\\one.exe",
    },
    {
      name: "Example",
      kind: "uwp",
      bundle_id: "Example.App_abc0123456789",
      launch_path: "shell:appsFolder\\Example.App_abc0123456789!Example",
    },
    {
      name: "Example",
      kind: "desktop",
      bundle_id: "C:\\Apps\\Two\\two.exe",
      launch_path: "C:\\Apps\\Three\\three.exe",
    },
    {
      name: "Other app",
      kind: "desktop",
      bundle_id: "C:\\Program Files\\Other\\other.exe",
      launch_path: '"C:\\Program Files\\Other\\other.exe" --from-menu',
    },
  ];
  const candidates = matchNativeApp(nativeAppCatalog(rows), "example");
  expect(candidates).toHaveLength(2);
  const [desktop, store] = candidates;
  expect(desktop.route).toEqual({ path: "C:\\Apps\\One\\one.exe" });
  expect(store.route).toEqual({ aumid: "Example.App_abc0123456789!Example" });
  expect(matchNativeApp(nativeAppCatalog(rows), "example", store.app_id)).toEqual([store]);
  expect(matchNativeApp(nativeAppCatalog(rows.slice(0, 1)), "example", store.app_id)).toEqual([]);
  expect(matchNativeApp(nativeAppCatalog(rows), "other")[0].route).toEqual({
    launch_path: rows[3].launch_path,
  });
});

type Args = Record<string, unknown>;
type PointerOptions = Pick<
  Parameters<typeof createNativeSession>[0],
  "dispatchPointer" | "dispatchBackgroundPointer" | "readPointerGeometry" | "waitForForegroundIdle"
>;

type NativeFixtureReply = { result: Args } | { error: Args } | null | undefined;

function nativeDriverFixture(
  tool: (name: string, args: Args) => Args,
  verifyWindow?: Parameters<typeof createNativeSession>[0]["verifyWindow"],
  replyEnvelope?: (name: string, args: Args) => NativeFixtureReply | Promise<NativeFixtureReply>,
  findLocalizedApp = vi.fn<
    NonNullable<Parameters<typeof createNativeSession>[0]["findLocalizedApp"]>
  >(async () => ({ status: "not_found" })),
  driverVersion?: string,
  pointerOptions?: PointerOptions,
) {
  function queueChild(): void {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    child.stdin.on("finish", () => child.emit("close"));
    child.stdin.on("data", (bytes: Buffer) => {
      const request = JSON.parse(bytes.toString());
      if (!request.id) return;
      const payload =
        request.method === "initialize"
          ? { result: { serverInfo: { name: "cua-driver", version: driverVersion } } }
          : replyEnvelope
            ? replyEnvelope(request.params.name, request.params.arguments)
            : {
                result: { structuredContent: tool(request.params.name, request.params.arguments) },
              };
      const send = (message: NativeFixtureReply) => {
        if (message === undefined || child.stdin.writableEnded) return;
        if (message === null) {
          if (!driverVersion) queueChild();
          child.emit("close");
          return;
        }
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...message }) + "\n");
      };
      if (payload instanceof Promise) void payload.then(send);
      else send(payload);
    });
    vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcessWithoutNullStreams);
  }
  queueChild();
  const native = createNativeSession({
    resolveDriver: async () => resolve("fixture/cua-driver.exe"),
    waitForForegroundIdle: async () => true,
    verifyWindow,
    findLocalizedApp,
    ...pointerOptions,
  });
  const call = async (args: Args) => {
    const observation = await native.call(args, signal());
    return { image: observation.image, result: JSON.parse(observation.text) };
  };
  return { call, close: native.close, native };
}

test.each([
  [undefined, "legacy", []],
  ["0.73.6", "legacy", []],
  ["0.73.7", "enabled", ["get_agent_cursor_state"]],
  ["0.73.7", "disabled", ["get_agent_cursor_state", "set_agent_cursor_enabled"]],
  ["0.73.7", "wrong session", ["get_agent_cursor_state"]],
  ["0.73.7", "unsupported", ["get_agent_cursor_state"]],
  ["0.73.7", "broken", ["get_agent_cursor_state"]],
] as const)("virtual cursor setup for driver %s (%s)", async (version, scenario, setup) => {
  const requests: [string, Args][] = [];
  const fixture = nativeDriverFixture(
    () => ({}),
    undefined,
    (name, args) => {
      requests.push([name, args]);
      if (name === "get_agent_cursor_state") {
        if (scenario === "broken") return null;
        if (scenario === "unsupported") return { error: { code: -32601, message: "Unavailable" } };
        return {
          result: {
            structuredContent: {
              session: scenario === "wrong session" ? "foreign-session" : args.session,
              enabled: scenario === "enabled",
            },
          },
        };
      }
      return { result: { structuredContent: name === "list_windows" ? { windows: [] } : {} } };
    },
    undefined,
    version,
  );
  try {
    if (scenario === "broken") {
      await expect(fixture.call({ action: "list_windows" })).rejects.toThrow();
    } else {
      await fixture.call({ action: "list_windows" });
      await fixture.call({ action: "list_windows" });
    }
    expect(requests.map(([name]) => name)).toEqual([
      "start_session",
      ...setup,
      ...(scenario === "broken" ? [] : ["list_windows", "list_windows"]),
    ]);
    const hostSession = requests[0][1].session;
    expect(hostSession).toMatch(/^codexbun-native-[a-f0-9-]+$/);
    expect(requests.every(([, args]) => args.session === hostSession)).toBe(true);
    if (scenario === "disabled") expect(requests[2][1].enabled).toBe(true);
  } finally {
    fixture.close();
  }
});

test("independent native sessions keep cursor setup and subsequent calls on their own driver session", async () => {
  function fixture() {
    const requests: [string, Args][] = [];
    const bridge = nativeDriverFixture(
      (name, args) => {
        requests.push([name, args]);
        if (name === "get_agent_cursor_state") return { session: args.session, enabled: false };
        if (name === "list_windows") return { windows: [] };
        return {};
      },
      undefined,
      undefined,
      undefined,
      "0.73.7",
    );
    return { ...bridge, requests };
  }
  const first = fixture();
  const second = fixture();
  try {
    await Promise.all([
      first.call({ action: "list_windows" }),
      second.call({ action: "list_windows" }),
    ]);
    first.close();
    await second.call({ action: "list_windows" });
    const ownSession = (entry: typeof first, reads: number) => {
      const id = entry.requests[0][1].session;
      expect(id).toMatch(/^codexbun-native-[a-f0-9-]+$/);
      expect(entry.requests.map(([name]) => name)).toEqual([
        "start_session",
        "get_agent_cursor_state",
        "set_agent_cursor_enabled",
        ...Array(reads).fill("list_windows"),
      ]);
      expect(entry.requests.every(([, args]) => args.session === id)).toBe(true);
      return id;
    };
    expect(ownSession(first, 1)).not.toBe(ownSession(second, 2));
  } finally {
    first.close();
    second.close();
  }
});

test("the native scheduler scopes known background pointer actions and reads, keeping shared or ambiguous work exclusive", () => {
  const resolveDriver = vi.fn(async () => "unused");
  const native = createNativeSession({ resolveDriver });
  const target = { pid: 14, window_id: 23 };
  expect(native.backgroundWindow({ action: "click", coordinate: [3, 4], ...target })).toBe("14:23");
  expect(native.backgroundWindow({ action: "capture", mode: "ax", ...target })).toBe("14:23");
  for (const args of [
    { ...target, action: "click", modifiers: ["ctrl"] },
    { ...target, action: "drag", from_coordinate: [1, 1], to_coordinate: [3, 4] },
    { ...target, action: "drag", delivery_mode: "background" },
    { ...target, action: "drag", delivery_mode: "foreground" },
    { ...target, action: "focus_app", raise_window: true },
    { ...target, action: "type", text: "clipboard or keyboard" },
    { ...target, action: "key", keys: "ctrl+v" },
    { ...target, action: "set_value", value: "example" },
    { ...target, action: "drag_path", delivery_mode: "background" },
    { ...target, action: "sequence" },
    { ...target, action: "wait_until" },
    { action: "capture", app: "screen" },
    { action: "capture", app: "example", pid: target.pid },
  ]) {
    expect(native.backgroundWindow(args)).toBeUndefined();
  }
  expect(resolveDriver).not.toHaveBeenCalled();
});

const target = { pid: 101, window_id: 102 };
const localWindow = { ...target, app_name: "charmap.exe", title: "Localized window title" };
const sibling = { ...localWindow, window_id: 103 };
const anotherProcess = { ...localWindow, pid: 104 };

function queryFixtureWindows(args: Args, windows: (typeof localWindow)[]) {
  return {
    // Return all processes when no app label is supplied, so the tests exercise the host's
    // exact PID/HWND checks even when the driver's enumeration contains unrelated windows.
    windows: windows.filter(
      (window) => typeof args.app !== "string" || window.app_name.includes(args.app),
    ),
  };
}

test("discovers full window captions without returning unrelated or off-screen candidates", async () => {
  const duplicate = { ...sibling, app_name: "other.exe" };
  const hidden = { ...anotherProcess, is_on_screen: false };
  const longTitle = "a".repeat(512);
  const tool = vi.fn((name: string) =>
    name === "list_windows"
      ? {
          windows: [
            localWindow,
            duplicate,
            hidden,
            { ...sibling, window_id: 105, title: `${localWindow.title} - unrelated` },
            { ...sibling, window_id: 106, title: `${longTitle}b` },
          ],
        }
      : {},
  );
  const { call, close } = nativeDriverFixture(tool);
  const args = { action: "list_windows", window_title: localWindow.title.toUpperCase() };
  try {
    expect((await call(args)).result).toEqual({ count: 2, windows: [localWindow, duplicate] });
    expect(tool).toHaveBeenCalledWith("list_windows", {
      on_screen_only: true,
      session: expect.any(String),
    });
    expect((await call({ ...args, app: localWindow.app_name })).result).toEqual({
      count: 2,
      windows: [localWindow, { ...hidden, visibility: "off_screen" }],
    });
    expect(
      (await call({ ...args, pid: duplicate.pid, window_id: duplicate.window_id })).result,
    ).toEqual({ count: 1, windows: [duplicate] });
    for (const window_title of ["Localized window", longTitle])
      expect((await call({ ...args, window_title })).result).toEqual({ count: 0, windows: [] });
    expect(
      tool.mock.calls
        .filter(([name]) => name !== "start_session")
        .every(([name]) => name === "list_windows"),
    ).toBe(true);
  } finally {
    close();
  }
});

test("window captions are scoped read selectors and cannot address capture or input", () => {
  const { discoveryScope } = createNativeSession({ resolveDriver: vi.fn() });
  const args = { action: "list_windows", window_title: "Window Caption" };
  expect(discoveryScope(args)).toBe(discoveryScope({ ...args, window_title: "window caption" }));
  expect(discoveryScope(args)).not.toBe(discoveryScope({ action: "list_windows" }));
  expect(discoveryScope(args)).not.toBe(discoveryScope({ ...args, window_title: "Other Caption" }));
  expect(discoveryScope(args)).not.toBe(discoveryScope({ ...args, ...target }));
  expect(() => validateNativeArguments(args)).not.toThrow();
  for (const rejected of [
    { ...args, window_title: "  " },
    { ...args, action: "capture", ...target },
    { ...args, action: "click", coordinate: [0, 0], ...target },
  ])
    expect(() => validateNativeArguments(rejected)).toThrow();
});

test("a localized registered name wins over lookalikes and binds input to the verified instance", async () => {
  const label = "计算器";
  const executable = "calculator.exe";
  const aumid = "Example.Calculator_abc0123456789!App";
  const intended = { ...target, app_name: executable, title: "Calculator" };
  const impostor = { ...intended, pid: 104, title: label };
  const lookalike = { ...sibling, app_name: "计算器助手", title: label };
  const windows = [intended, impostor, lookalike];
  let instance = "original";
  const lookup = vi.fn(async (name: string) =>
    name === label
      ? { status: "found" as const, aumid, executable }
      : { status: "not_found" as const },
  );
  const verify = vi.fn(async (pid: number, windowId: number) => ({
    instance: JSON.stringify([pid, windowId, instance]),
    label: executable,
    context: "",
    reusable: true,
    aumid: pid === target.pid ? aumid : "Example.Other_abc0123456789!App",
  }));
  const tool = vi.fn((name: string, args: Args) =>
    name === "list_windows" ? queryFixtureWindows(args, windows) : { ...target, elements: [] },
  );
  const { call, close } = nativeDriverFixture(tool, verify, undefined, lookup);
  try {
    expect((await call({ action: "list_windows", app: label })).result).toEqual({
      count: 1,
      windows: [intended],
    });
    expect(tool).toHaveBeenCalledWith(
      "list_windows",
      expect.objectContaining({ app: executable, on_screen_only: false }),
    );
    expect(verify).not.toHaveBeenCalledWith(lookalike.pid, lookalike.window_id);
    expect((await call({ action: "capture", app: label, mode: "ax" })).result).toMatchObject(
      target,
    );
    expect(
      (await call({ action: "key", keys: "tab", app: label, ...target })).result,
    ).toMatchObject({
      ok: true,
    });
    expect(
      (
        await call({
          action: "key",
          keys: "tab",
          app: label,
          pid: sibling.pid,
          window_id: sibling.window_id,
        })
      ).result,
    ).toMatchObject({
      code: "input_target_mismatch",
    });
    instance = "replaced";
    await expect(call({ action: "key", keys: "tab", app: label, ...target })).rejects.toMatchObject(
      {
        code: "changed",
      },
    );
    expect(tool.mock.calls.filter(([action]) => action === "press_key")).toHaveLength(1);
    expect((await call({ action: "list_windows", app: label, pid: impostor.pid })).result).toEqual({
      count: 0,
      windows: [],
    });
    lookup.mockClear();
    expect((await call({ action: "list_windows", app: executable })).result).toEqual({
      count: 2,
      windows: [intended, impostor],
    });
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

test("a localized installed app alias outranks a partial match and must survive the launch recheck", async () => {
  const label = "计算器";
  const bundle = "Example.Calculator_abc0123456789";
  const aumid = bundle + "!App";
  const executable = "calculator.exe";
  const lookup = vi.fn(async () => ({ status: "found" as const, aumid, executable }));
  const tool = vi.fn((name: string): Args =>
    name === "list_apps"
      ? {
          apps: [
            {
              name: "Calculator",
              kind: "uwp",
              bundle_id: bundle,
              launch_path: "shell:appsfolder\\" + aumid,
            },
            {
              name: "计算器助手",
              kind: "desktop",
              bundle_id: "C:\\Fixture\\calc-helper.exe",
              launch_path: "C:\\Fixture\\calc-helper.exe",
            },
          ],
        }
      : {},
  );
  const { call, close } = nativeDriverFixture(tool, undefined, undefined, lookup);
  try {
    const listed = (await call({ action: "list_apps", app: label })).result;
    expect(listed).toMatchObject({
      count: 1,
      apps: [{ name: "Calculator", publisher_identity: bundle }],
    });
    lookup
      .mockResolvedValueOnce({ status: "found", aumid, executable })
      .mockResolvedValueOnce({ status: "found", aumid: bundle + "!Other", executable });
    expect(
      (await call({ action: "launch_app", app: label, app_id: listed.apps[0].app_id })).result,
    ).toMatchObject({ code: "app_registration_changed" });
    expect(tool.mock.calls.map(([name]) => name)).not.toContain("launch_app");
  } finally {
    close();
  }
});

test("conflicting exact app registrations cannot fall back to a lookalike launch or window", async () => {
  const label = "计算器";
  const helper = "C:\\Fixture\\calc-helper.exe";
  const lookalike = { ...target, app_name: "计算器助手", title: "Helper" };
  const lookup = vi.fn(async () => ({ status: "ambiguous" as const }));
  const tool = vi.fn((name: string, args: Args) => {
    if (name === "start_session") return {};
    if (name === "list_windows") return queryFixtureWindows(args, [lookalike]);
    if (name === "list_apps")
      return {
        apps: [{ name: "计算器助手", kind: "desktop", bundle_id: helper, launch_path: helper }],
      };
    throw new Error(`Unexpected dispatch of ${name}`);
  });
  const { call, close } = nativeDriverFixture(tool, undefined, undefined, lookup);
  try {
    expect((await call({ action: "launch_app", app: label })).result).toMatchObject({
      code: "app_ambiguous",
    });
    expect((await call({ action: "list_windows", app: label })).result).toMatchObject({
      code: "window_ambiguous",
    });
    expect((await call({ action: "capture", app: label, mode: "ax" })).result).toMatchObject({
      code: "window_ambiguous",
    });
    expect(tool.mock.calls.map(([name]) => name)).toEqual([
      "start_session",
      "list_apps",
      "list_windows",
      "list_windows",
    ]);
  } finally {
    close();
  }
});

test("an unavailable exact app lookup refuses fuzzy launch, discovery, capture and focus", async () => {
  const label = "计算器";
  const helper = "C:\\Fixture\\calc-helper.exe";
  const lookalike = { ...target, app_name: "计算器助手", title: "Helper" };
  const lookup = vi.fn<NonNullable<Parameters<typeof createNativeSession>[0]["findLocalizedApp"]>>(
    async () => ({ status: "unavailable" }),
  );
  const tool = vi.fn((name: string, args: Args) => {
    if (name === "list_windows") return queryFixtureWindows(args, [lookalike]);
    if (name === "list_apps")
      return {
        apps: [{ name: "计算器助手", kind: "desktop", bundle_id: helper, launch_path: helper }],
      };
    return {};
  });
  const { call, close } = nativeDriverFixture(tool, undefined, undefined, lookup);
  try {
    for (const args of [
      { action: "launch_app" },
      { action: "list_apps" },
      { action: "list_windows" },
      { action: "capture", mode: "ax" },
      { action: "focus_app", raise_window: true },
    ])
      expect((await call({ app: label, ...args })).result).toMatchObject({
        code: "app_catalog_unavailable",
      });
    lookup.mockResolvedValueOnce({ status: "not_found" });
    expect((await call({ action: "list_windows", app: label })).result).toEqual({
      count: 1,
      windows: [lookalike],
    });
    // If the initial search returned a clean negative, failing the second check still blocks dispatch.
    lookup.mockResolvedValueOnce({ status: "not_found" });
    expect((await call({ action: "launch_app", app: label })).result).toMatchObject({
      code: "app_catalog_unavailable",
    });
    expect(
      tool.mock.calls.every(([name]) =>
        ["start_session", "list_apps", "list_windows"].includes(name),
      ),
    ).toBe(true);
  } finally {
    close();
  }
});

test("offers a read-only window lookup only for an exact, unique, running desktop registration", async () => {
  const app = "Character Map";
  const executable = "C:\\Windows\\System32\\charmap.exe";
  const registration = {
    name: app,
    kind: "desktop",
    bundle_id: executable,
    launch_path: executable,
    pid: target.pid,
    running: true,
  };
  let records: Args[] = [registration];
  const tool = vi.fn((name: string, args: Args): Args => {
    if (name === "list_apps") return { apps: records };
    if (name === "list_windows") return queryFixtureWindows(args, [localWindow]);
    return {};
  });
  const { call, close } = nativeDriverFixture(tool);
  try {
    const list = async (args: Args) => (await call({ action: "list_apps", ...args })).result;
    const listed = await list({ app });
    expect(listed).toMatchObject({
      count: 1,
      apps: [{ name: app, kind: "desktop", running: true, pid: target.pid }],
      read_only_lookup: { action: "list_windows", app: "charmap.exe" },
    });
    expect(JSON.stringify(listed)).not.toContain(localWindow.title);
    expect((await call(listed.read_only_lookup)).result).toEqual({
      count: 1,
      windows: [localWindow],
    });
    expect(tool).toHaveBeenCalledWith(
      "list_windows",
      expect.objectContaining({ app: "charmap.exe" }),
    );
    expect(tool.mock.calls.find(([name]) => name === "list_windows")?.[1]).not.toHaveProperty(
      "pid",
    );
    expect(await list({ app: "charmap.exe" })).toHaveProperty("read_only_lookup");
    const fuzzy = await list({ app: "Character" });
    expect(fuzzy).toMatchObject({ count: 1 });
    expect(fuzzy).not.toHaveProperty("read_only_lookup");
    expect(await list({ app: "Unrelated" })).not.toHaveProperty("read_only_lookup");
    expect(await list({})).not.toHaveProperty("read_only_lookup");
    const excluded = await list({ app, pid: target.pid + 1 });
    expect(excluded).toEqual({ count: 0, apps: [] });
    records = [{ ...registration, running: false, pid: undefined }];
    expect(await list({ app })).not.toHaveProperty("read_only_lookup");
    records = [
      registration,
      {
        ...registration,
        bundle_id: "C:\\Other\\charmap.exe",
        launch_path: "C:\\Other\\charmap.exe",
        pid: target.pid + 1,
      },
    ];
    expect(await list({ app })).not.toHaveProperty("read_only_lookup");
    records = [{ name: app, pid: target.pid, running: true }];
    expect(await list({ app })).not.toHaveProperty("read_only_lookup");
    expect(tool.mock.calls.map(([name]) => name)).not.toContain("launch_app");
  } finally {
    close();
  }
});

test("uses a launch alias only for the verified process and window without revealing its title at launch", async () => {
  const label = "Character Map";
  const executable = "C:\\Windows\\System32\\charmap.exe";
  let windows = [localWindow, sibling, anotherProcess];
  let running = false;
  const tool = vi.fn((name: string, args: Args): Args => {
    switch (name) {
      case "list_apps":
        return {
          apps: [
            {
              name: label,
              kind: "desktop",
              bundle_id: executable,
              launch_path: executable,
              running,
              pid: running ? target.pid : undefined,
            },
          ],
        };
      case "launch_app":
        running = true;
        return { ...target, windows: [localWindow], message: localWindow.title };
      case "list_windows":
        return queryFixtureWindows(args, windows);
      case "get_window_state":
        return { ...target, elements: [] };
      default:
        return {};
    }
  });
  const { call, close } = nativeDriverFixture(tool);
  try {
    const alias = { app: label, ...target };
    const capture = (args: Args) => call({ action: "capture", mode: "ax", ...args });
    expect((await capture(alias)).result).toMatchObject({ code: "window_not_found" });
    const launched = await call({ action: "launch_app", app: label });
    expect(launched.result).toMatchObject({ verified: true, windows: [target] });
    expect(launched.result.windows).toEqual([target]);
    expect(JSON.stringify(launched.result)).not.toContain(localWindow.title);
    expect((await call({ action: "list_windows", ...alias })).result).toEqual({
      count: 1,
      windows: [localWindow],
    });
    expect((await capture(alias)).result).toMatchObject({
      ...target,
      window_title: localWindow.title,
    });
    expect((await call({ action: "key", keys: "tab", ...alias })).result).toMatchObject({
      ok: true,
    });
    expect(
      (await call({ action: "key", keys: "tab", ...alias, window_id: sibling.window_id })).result,
    ).toMatchObject({ code: "input_target_mismatch" });
    expect((await capture({ ...alias, window_id: sibling.window_id })).result).toMatchObject({
      code: "window_not_found",
    });
    expect((await capture({ ...alias, pid: anotherProcess.pid })).result).toMatchObject({
      code: "window_not_found",
    });
    expect((await capture({ ...target, app: "Unrelated App" })).result).toMatchObject({
      code: "window_not_found",
    });
    expect((await capture({ app: label, pid: target.pid })).result).toMatchObject({
      code: "window_not_found",
    });
    expect(tool.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(1);

    expect((await capture(alias)).result).toMatchObject(target);
    windows = [{ ...localWindow, app_name: "other.exe" }, sibling, anotherProcess];
    expect((await call({ action: "key", keys: "tab", ...alias })).result).toMatchObject({
      code: "input_target_mismatch",
    });
    expect(tool.mock.calls.filter(([name]) => name === "press_key")).toHaveLength(1);
    expect((await capture(alias)).result).toMatchObject({ code: "window_not_found" });
    windows = [localWindow, sibling, anotherProcess];
    const reused = (await call({ action: "launch_app", app: label })).result;
    expect(reused).toMatchObject({
      verified: true,
      reused_existing: true,
      code: "window_ambiguous",
    });
    expect(reused.windows).toEqual([target, { pid: sibling.pid, window_id: sibling.window_id }]);
  } finally {
    close();
  }
});

test("capture and focus require a unique native window and clear earlier input bindings on ambiguity", async () => {
  const tool = vi.fn((name: string, args: Args): Args =>
    name === "list_windows"
      ? queryFixtureWindows(args, [localWindow, sibling, anotherProcess])
      : { ...target, elements: [] },
  );
  const { call, close } = nativeDriverFixture(tool);
  try {
    for (const ambiguous of [
      { action: "capture", mode: "ax", app: localWindow.app_name },
      { action: "capture", mode: "ax", pid: target.pid },
      { action: "focus_app", app: localWindow.app_name, pid: target.pid, raise_window: true },
    ]) {
      expect((await call({ action: "capture", mode: "ax", ...target })).result).toMatchObject(
        target,
      );
      const before = tool.mock.calls.length;
      expect((await call(ambiguous)).result).toMatchObject({ code: "window_ambiguous" });
      expect((await call({ action: "key", keys: "tab" })).result).toMatchObject({
        code: "input_target_required",
      });
      expect(tool.mock.calls.slice(before).map(([name]) => name)).toEqual(["list_windows"]);
    }
  } finally {
    close();
  }
});

test("a native capture with missing or mismatched response identity exposes no content and leaves no input target", async () => {
  let identity: Args = target;
  const tool = vi.fn((name: string): Args =>
    name === "list_windows"
      ? { windows: [localWindow] }
      : {
          ...identity,
          screenshot_base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l4sAAAAASUVORK5CYII=",
          elements: [{ element_index: 1, element_token: "fixture:1", label: "Do not expose" }],
        },
  );
  const { call, close } = nativeDriverFixture(tool);
  try {
    for (const badIdentity of [{ pid: target.pid }, anotherProcess, sibling]) {
      identity = target;
      expect((await call({ action: "capture", mode: "ax", ...target })).result).toMatchObject(
        target,
      );
      identity = badIdentity;
      const refused = await call({ action: "capture", mode: "som", ...target });
      expect(refused.result).toMatchObject({ code: "window_identity_mismatch" });
      expect(refused.result).not.toHaveProperty("elements");
      expect(refused.image).toBeUndefined();
      expect((await call({ action: "key", keys: "tab" })).result).toMatchObject({
        code: "input_target_required",
      });
    }
  } finally {
    close();
  }
});

const fixturePng =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=";

function nativeCompositeFixture(
  read: (name: string, args: Args) => Args | undefined,
  geometry = () => "fixture-geometry",
  options?: PointerOptions,
) {
  const tool = vi.fn(
    (name: string, args: Args): Args =>
      read(name, args) ??
      (name === "list_windows"
        ? { windows: [localWindow] }
        : name === "get_window_state"
          ? { ...target, screenshot_base64: fixturePng, elements: [] }
          : { effect: "confirmed" }),
  );
  const { native, close } = nativeDriverFixture(
    tool,
    async (pid, hwnd) => ({
      instance: `${pid}:${hwnd}`,
      context: "fixture",
      label: "fixture.exe",
      reusable: true,
      geometry: geometry(),
    }),
    undefined,
    undefined,
    options ? "0.73.7" : undefined,
    options,
  );
  return {
    native,
    close,
    tool,
    async run(input: Args, stop = signal(), guard = vi.fn(), markDispatched?: () => void) {
      const args = native.prepare({ ...target, ...input });
      const approved = await native.approvalBinding(args, stop);
      const receipt = await native.call(args, stop, approved, guard, undefined, markDispatched);
      return JSON.parse(receipt.text);
    },
  };
}

const axControl = (label: string, revision: number) => ({
  element_index: 1,
  element_token: `frame-${revision}:1`,
  label,
  role: "button",
});

function axRows(count: number) {
  return Array.from({ length: count }, (_, offset) => {
    const index = offset + 1;
    return {
      ...axControl(`Control ${index}`, 2),
      element_index: index,
      element_token: `frame-2:${index}`,
    };
  });
}

test("a large AX capture publishes and binds a control beyond the former limits", async () => {
  const elements = axRows(440);
  const fixture = nativeCompositeFixture((tool) =>
    tool === "get_window_state" ? { ...target, elements, ui_tree_revision: 2 } : undefined,
  );
  try {
    const capture = await fixture.run({ action: "capture", mode: "ax" });
    expect(capture.elements).toHaveLength(440);
    expect(capture.truncated).toBeUndefined();
    expect(capture.elements.at(-1)).toEqual({ index: 440, label: "Control 440", role: "button" });
    expect(fixture.tool).toHaveBeenCalledWith(
      "get_window_state",
      expect.objectContaining({ max_elements: 500 }),
    );
    await expect(fixture.run({ action: "click", element: 440 })).resolves.toMatchObject({
      ok: true,
    });
    expect(fixture.tool).toHaveBeenCalledWith(
      "click",
      expect.objectContaining({ element_token: "frame-2:440", ui_tree_revision: 2 }),
    );
  } finally {
    fixture.close();
  }
});

test("AX text keeps complete UTF-8 rows within budget without hiding selector ambiguity", async () => {
  const value = '曲🙂"'.repeat(125);
  const elements = axRows(499).map((row, i) => ({
    ...row,
    label: i === 0 || i === 498 ? "Start" : "曲🙂".repeat(80),
    is_password: false,
    value,
  }));
  let reportTruncation = false;
  const fixture = nativeCompositeFixture((tool) =>
    tool === "get_window_state"
      ? { ...target, elements, ...(reportTruncation && { truncated: true }) }
      : undefined,
  );
  try {
    const capture = await fixture.run({ action: "capture", mode: "ax" });
    expect(capture.truncated).toBe(true);
    expect(capture.elements.length).toBeGreaterThan(1);
    expect(capture.elements.length).toBeLessThan(499);
    expect(capture.elements.filter((row: { label: string }) => row.label === "Start")).toHaveLength(
      1,
    );
    expect(Buffer.byteLength(JSON.stringify(capture))).toBeLessThanOrEqual(MAX_COMPUTER_TEXT_BYTES);
    expect(
      Buffer.byteLength(
        JSON.stringify({
          ...capture,
          elements: [
            ...capture.elements,
            {
              ...capture.elements.at(-1),
              index: capture.elements.length + 1,
            },
          ],
        }),
      ),
    ).toBeGreaterThan(MAX_COMPUTER_TEXT_BYTES);
    await expect(fixture.run({ action: "click", element: 499 })).resolves.toMatchObject({
      ok: false,
      code: "stale_element",
    });
    const wait = { action: "wait_until", selector: { label: "Start" } };
    await expect(fixture.run(wait)).resolves.toMatchObject({ code: "condition_ambiguous" });
    reportTruncation = true;
    await expect(fixture.run(wait)).resolves.toMatchObject({ code: "condition_incomplete" });
    reportTruncation = false;
    elements.push({ ...elements[1], element_index: 500, element_token: "frame-2:500" });
    await expect(fixture.run(wait)).resolves.toMatchObject({ code: "condition_incomplete" });
    expect(fixture.tool).not.toHaveBeenCalledWith("click", expect.anything());
  } finally {
    fixture.close();
  }
});

test("a sequence rebinds exact selectors and an expanded plan reuses no frame tokens", async () => {
  let revision = 0;
  const fixture = nativeCompositeFixture((tool) =>
    tool === "get_window_state"
      ? { ...target, ui_tree_revision: ++revision, elements: [axControl("Continue", revision)] }
      : undefined,
  );
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    const sequence = {
      action: "sequence",
      plan_id: "format-rows",
      steps: [
        { action: "scroll", direction: "down" },
        { action: "click", selector: { label: "Continue", role: "button" } },
      ],
    };
    const guard = vi.fn();
    await expect(fixture.run(sequence, signal(), guard)).resolves.toMatchObject({
      ok: true,
      completed: 2,
      total: 2,
      plan_saved: true,
    });
    expect(() =>
      validateNativeArguments({ ...sequence, steps: [{ action: "type", text: "draft" }] }),
    ).toThrow();
    expect(guard.mock.calls.length).toBeGreaterThan(2);
    expect(fixture.native.prepare({ action: "sequence", plan_id: "format-rows" })).toEqual(
      sequence,
    );
    const backgroundReuse = {
      action: "sequence",
      plan_id: "format-rows",
      delivery_mode: "background",
    };
    const expanded = fixture.native.prepare(backgroundReuse);
    expect(expanded).toEqual({ ...sequence, delivery_mode: "background" });
    expect(() => validateNativeArguments(expanded)).not.toThrow();
    expect(nativeCapabilities(expanded)).toEqual(["navigate", "submit", "read"]);
    const reuseGuard = vi.fn();
    await expect(fixture.run(backgroundReuse, signal(), reuseGuard)).resolves.toMatchObject({
      ok: true,
      completed: 2,
    });
    expect(reuseGuard).toHaveBeenCalled();
    const clicks = fixture.tool.mock.calls
      .filter(([tool]) => tool === "click")
      .map(([, args]) => args);
    expect(clicks).toMatchObject([
      { ...target, element_token: "frame-2:1", ui_tree_revision: 2 },
      { ...target, element_token: "frame-3:1", ui_tree_revision: 3 },
    ]);
  } finally {
    fixture.close();
  }
});

test("invalid tail preflights before input and uncertain input stops the rest of a sequence", async () => {
  const fixture = nativeCompositeFixture((tool) =>
    tool === "type_text" ? { effect: "unverifiable" } : undefined,
  );
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    await expect(
      fixture.run({
        action: "sequence",
        steps: [
          { action: "type", text: "sample" },
          { action: "key", keys: "win+r" },
        ],
      }),
    ).resolves.toMatchObject({ ok: false, code: "blocked_input" });
    expect(fixture.tool).not.toHaveBeenCalledWith("type_text", expect.anything());
    expect(() =>
      validateNativeArguments({
        action: "sequence",
        steps: [
          { action: "key", keys: "tab" },
          { action: "click", element: 0 },
        ],
      }),
    ).toThrow();
    await expect(
      fixture.run({
        action: "sequence",
        steps: [
          { action: "type", text: "sample" },
          { action: "key", keys: "tab" },
        ],
      }),
    ).resolves.toMatchObject({
      ok: false,
      completed: 0,
      total: 2,
      do_not_replay: true,
      verdict: { status: "unverified" },
    });
    expect(fixture.tool.mock.calls.filter(([tool]) => tool === "type_text")).toHaveLength(1);
    expect(fixture.tool).not.toHaveBeenCalledWith("press_key", expect.anything());
  } finally {
    fixture.close();
  }
});

test.each(["none", "direct", "sequence"] as const)(
  "a refused click with unknown dispatch uses available readback guidance (%s)",
  async (readback) => {
    const fixture = nativeCompositeFixture((tool) => {
      if (tool === "click")
        return { status: "refused", effect: "refused", refusal: { code: "stale_revision" } };
      if (tool === "get_window_state") return { ...target, elements: [axControl("Continue", 1)] };
    });
    try {
      const capture = readback === "none" ? {} : { capture_after: true, mode: "ax" };
      const click = { action: "click", element: 1 };
      await fixture.run({ action: "capture", mode: "ax" });
      const result = await fixture.run(
        readback === "direct"
          ? { ...click, ...capture }
          : { action: "sequence", steps: [click, { action: "key", keys: "tab" }], ...capture },
      );
      if (readback !== "direct")
        expect(result).toMatchObject({ completed: 0, do_not_replay: true });
      const receipt = readback === "direct" ? result : result.steps[0];
      expect(receipt).toMatchObject({
        do_not_replay: true,
        dispatch: "unknown",
        code: "stale_revision",
        reason_code: "stale_revision",
        verdict: {
          status: "refused",
          ...(readback === "none"
            ? { guidance: expect.stringContaining("Capture the same window") }
            : {
                recommended: "inspect_readback",
                guidance: expect.stringContaining("Dispatch is unknown. Do not replay or escalate"),
              }),
        },
      });
      if (readback !== "none") expect(result.elements).toHaveLength(1);
      expect(fixture.tool).not.toHaveBeenCalledWith("press_key", expect.anything());
    } finally {
      fixture.close();
    }
  },
);
test("a background-only sequence forwards a capture-bound click and stops on driver refusal", async () => {
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "get_window_state")
      return { ...target, capture_id: "fixture-window-capture", screenshot_base64: fixturePng };
    if (tool === "click")
      return {
        status: "refused",
        effect: "refused",
        code: "background_unavailable",
        dispatched: false,
        committed: "not_committed",
        delivery_mode: "background",
      };
  });
  try {
    await fixture.run({ action: "capture", mode: "vision" });
    const result = await fixture.run({
      action: "sequence",
      app: localWindow.app_name,
      delivery_mode: "background",
      steps: [
        { action: "click", coordinate: [2, 3] },
        { action: "key", keys: "tab" },
      ],
    });
    expect(result).toMatchObject({
      ok: false,
      completed: 0,
      total: 2,
      steps: [
        {
          action: "click",
          code: "background_unavailable",
          committed: "not_committed",
          verdict: {
            status: "refused",
            guidance: expect.stringContaining("new background action"),
          },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("foreground");
    expect(fixture.tool).toHaveBeenCalledWith(
      "click",
      expect.objectContaining({
        ...target,
        delivery_mode: "background",
        capture_id: "fixture-window-capture",
        x: 2,
        y: 3,
        count: 1,
      }),
    );
    expect(fixture.tool).not.toHaveBeenCalledWith("press_key", expect.anything());
  } finally {
    fixture.close();
  }
});

test("sequence rejects foreground and step delivery overrides before any dispatch", async () => {
  const fixture = nativeCompositeFixture(() => undefined);
  try {
    await fixture.run({ action: "capture", mode: "vision" });
    fixture.tool.mockClear();
    const click = { action: "click", coordinate: [2, 3] };
    const sequence = { ...target, action: "sequence", steps: [click] };
    const guard = vi.fn();
    for (const input of [
      { ...sequence, delivery_mode: "foreground" },
      { ...sequence, steps: [{ ...click, delivery_mode: "background" }] },
      {
        ...sequence,
        delivery_mode: "background",
        steps: [click, { action: "key", keys: "tab", delivery_mode: "foreground" }],
      },
    ]) {
      await expect(fixture.native.call(input, signal(), undefined, guard)).rejects.toMatchObject({
        code: "invalid_arguments",
      });
    }
    expect(fixture.tool).not.toHaveBeenCalled();
    expect(guard).not.toHaveBeenCalled();
  } finally {
    fixture.close();
  }
});

test("a refused sequence step preserves the committed prefix and omits undispatched steps", async () => {
  const fixture = nativeCompositeFixture((tool) =>
    tool === "press_key" ? { committed: "not_committed" } : undefined,
  );
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    await expect(
      fixture.run({
        action: "sequence",
        steps: [
          { action: "scroll", direction: "down" },
          { action: "key", keys: "tab" },
          { action: "type", text: "not sent" },
        ],
      }),
    ).resolves.toMatchObject({
      ok: false,
      completed: 1,
      total: 3,
      do_not_replay: true,
      verdict: { status: "refused" },
      steps: [
        { index: 0, ok: true, action: "scroll" },
        { index: 1, ok: false, action: "key", committed: "not_committed" },
      ],
    });
    expect(fixture.tool).not.toHaveBeenCalledWith("type_text", expect.anything());
  } finally {
    fixture.close();
  }
});

test("a sequence deadline during its first dispatch reports an uncertain input and never replays it", async () => {
  const deadline = new AbortController();
  const actualTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 30_000 ? deadline.signal : actualTimeout(ms)));
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "type_text") deadline.abort();
    return undefined;
  });
  const markDispatched = vi.fn();
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    await expect(
      fixture.run(
        {
          action: "sequence",
          steps: [
            { action: "type", text: "draft" },
            { action: "key", keys: "tab" },
          ],
        },
        signal(),
        vi.fn(),
        markDispatched,
      ),
    ).resolves.toMatchObject({
      ok: false,
      code: "sequence_timeout",
      completed: 0,
      total: 2,
      do_not_replay: true,
      verdict: { status: "unverified" },
      steps: [{ index: 0, action: "type", verdict: { status: "unverified" } }],
    });
    expect(markDispatched).toHaveBeenCalledOnce();
    expect(fixture.tool.mock.calls.filter(([tool]) => tool === "type_text")).toHaveLength(1);
    expect(fixture.tool).not.toHaveBeenCalledWith("press_key", expect.anything());
  } finally {
    fixture.close();
    timeout.mockRestore();
  }
});

test("wait_until polls only AX and reports success, duplicate controls, deadline, and cancellation", async () => {
  let poll = 0;
  let mode = "late";
  const fixture = nativeCompositeFixture((tool) => {
    if (tool !== "get_window_state") return;
    poll++;
    const found = axControl("Ready", poll);
    return {
      ...target,
      elements:
        mode === "duplicate"
          ? [found, { ...found, element_index: 2 }]
          : mode === "late" && poll >= 3
            ? [found]
            : [],
    };
  });
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    const args = { action: "wait_until", selector: { label: "Ready" }, timeout_ms: 700 };
    await expect(fixture.run(args)).resolves.toMatchObject({ ok: true });
    mode = "duplicate";
    await expect(fixture.run(args)).resolves.toMatchObject({
      ok: false,
      code: "condition_ambiguous",
    });
    mode = "missing";
    const stop = new AbortController();
    const cancelled = expect(fixture.run(args, stop.signal)).rejects.toMatchObject({
      code: "computer_stopped",
    });
    setTimeout(() => stop.abort(), 30);
    await cancelled;
    expect(
      fixture.tool.mock.calls.every(
        ([tool, args]) =>
          !["click", "type_text", "press_key"].includes(tool) && args.include_screenshot !== true,
      ),
    ).toBe(true);
  } finally {
    fixture.close();
  }
  const timeoutFixture = nativeCompositeFixture(() => undefined);
  try {
    await timeoutFixture.run({ action: "capture", mode: "ax" });
    await expect(
      timeoutFixture.run({ action: "wait_until", selector: { label: "Absent" }, timeout_ms: 250 }),
    ).resolves.toMatchObject({ ok: false, code: "condition_timeout" });
  } finally {
    timeoutFixture.close();
  }
});

test("the native protocol rejects raising a window with explicit background delivery", () => {
  const focus = { action: "focus_app", app: "fixture.exe", raise_window: true };
  expect(() => validateNativeArguments(focus)).not.toThrow();
  expect(() => validateNativeArguments({ ...focus, delivery_mode: "foreground" })).not.toThrow();
  expect(() => validateNativeArguments({ ...focus, delivery_mode: "background" })).toThrow();
  expect(() =>
    validateNativeArguments({ ...focus, delivery_mode: "background", raise_window: false }),
  ).not.toThrow();
});

test("native background refusals offer foreground only when delivery mode was omitted", async () => {
  const fixture = nativeCompositeFixture((name) =>
    name === "click"
      ? {
          status: "refused",
          effect: "refused",
          code: "background_unavailable",
          dispatched: false,
          committed: "not_committed",
          delivery_mode: "background",
        }
      : undefined,
  );
  try {
    const click = { action: "click", coordinate: [2, 3] };
    for (const explicit of [false, true]) {
      await fixture.run({ action: "capture", mode: "vision" });
      const result = await fixture.run({
        ...click,
        ...(explicit && { delivery_mode: "background" }),
      });
      expect(result).toMatchObject({
        ok: false,
        code: "background_unavailable",
        requested_delivery_mode: "background",
        committed: "not_committed",
        verdict: { status: "refused", recommended: "capture" },
      });
      expect(result.do_not_replay).toBeUndefined();
      if (explicit) expect(result.verdict.guidance).not.toContain("foreground");
      else expect(result.verdict.guidance).toContain('delivery_mode="foreground"');
    }
    const clicks = fixture.tool.mock.calls.filter(([name]) => name === "click");
    expect(clicks).toHaveLength(2);
    expect(clicks.every(([, args]) => args.delivery_mode === "background")).toBe(true);
    expect(fixture.tool).not.toHaveBeenCalledWith("bring_to_front", expect.anything());
  } finally {
    fixture.close();
  }
});

const coordinateDrag = { action: "drag", from_coordinate: [2, 3], to_coordinate: [4, 7] };

test("the native protocol accepts timed drags within bounds, including the first sequence step", () => {
  for (const duration_ms of [1, 450, 3000]) {
    const drag = { ...coordinateDrag, duration_ms };
    expect(() => validateNativeArguments(drag)).not.toThrow();
    expect(() => validateNativeArguments({ action: "sequence", steps: [drag] })).not.toThrow();
  }
  for (const duration_ms of [0, 450.5, 3001, "450"]) {
    const drag = { ...coordinateDrag, duration_ms };
    expect(() => validateNativeArguments(drag)).toThrow();
    expect(() => validateNativeArguments({ action: "sequence", steps: [drag] })).toThrow();
  }
  expect(() =>
    validateNativeArguments({ action: "click", coordinate: [2, 3], duration_ms: 450 }),
  ).toThrow();
});

test.each(["direct", "after focus"])(
  "ordinary drag refuses a stale geometry or DPI fingerprint (%s)",
  async (scenario) => {
    const geometryAtCapture = "[0,0,32,16,96]";
    const changedDpi = "[0,0,32,16,168]";
    let geometry = geometryAtCapture;
    const fixture = nativeCompositeFixture(
      (tool) => {
        if (tool === "bring_to_front") geometry = changedDpi;
      },
      () => geometry,
    );
    try {
      await fixture.run({ action: "capture", mode: "vision" });
      if (scenario !== "after focus") geometry = changedDpi;
      const result = await fixture.run({
        ...coordinateDrag,
        delivery_mode: "foreground",
        ...(scenario === "after focus" && { bring_to_front: true }),
        capture_after: true,
      });
      expect(result).toMatchObject({
        ok: false,
        code: "window_geometry_changed",
        verdict: { status: "refused" },
      });
      expect(fixture.tool.mock.calls.map(([name]) => name)).not.toContain("drag");
      expect(fixture.tool.mock.calls.map(([name]) => name)).not.toContain("press_key");
      expect(fixture.tool.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(
        1,
      );
      if (scenario === "after focus")
        expect(fixture.tool).toHaveBeenCalledWith(
          "bring_to_front",
          expect.objectContaining(target),
        );
    } finally {
      fixture.close();
    }
  },
);

const captureBounds = { x: 100, y: 200, width: 32, height: 16 };
const pointerGeometry: SyntheticPenGeometry = {
  thread: 1,
  outer: captureBounds,
  client: captureBounds,
  capture: captureBounds,
  desktop: { x: 0, y: 0, width: 1920, height: 1080 },
  dpi: 96,
};

function syntheticContact(foreground = target.window_id) {
  const send = vi.fn<WindowsPen["send"]>(() => true);
  const readPointerGeometry = vi.fn(async () => pointerGeometry);
  const waitForForegroundIdle = vi.fn(async () => true);
  const dispatchPointer = vi.fn<NonNullable<PointerOptions["dispatchPointer"]>>(
    async (pointerTarget, points, options) => {
      let time = 0;
      return runSyntheticPenPath(
        {
          window: () => ({ geometry: pointerGeometry, foreground }),
          hit: () => true,
          activity: () => ({
            x: 25,
            y: 25,
            tick: 1,
            nowTick: 1000 + Math.floor(time),
            blocked: false,
          }),
          start: () => true,
          send,
          close: () => {},
        },
        pointerTarget,
        points,
        options,
        () => time,
        async (ms) => {
          time += ms;
        },
      );
    },
  );
  return { send, readPointerGeometry, waitForForegroundIdle, dispatchPointer };
}

const threePoints = [
  [2, 3],
  [4, 7],
  [9, 6],
];

test("foreground path holds through turns, then reads back without claiming an effect", async () => {
  const pointer = syntheticContact();
  const fixture = nativeCompositeFixture(() => undefined, undefined, pointer);
  try {
    await fixture.run({ action: "capture", mode: "vision" });
    const result = await fixture.run({
      action: "drag_path",
      path: threePoints,
      capture_after: true,
      delivery_mode: "foreground",
    });
    expect(result).toMatchObject({
      ok: true,
      completed: 1,
      total: 1,
      delivery_mode: "foreground",
      path: "synthetic_pen",
      dispatched: true,
      committed: "unproven",
      verdict: { status: "unverified" },
      do_not_replay: true,
    });
    const frames = pointer.send.mock.calls;
    expect(frames.filter(([phase]) => phase === "down")).toHaveLength(1);
    expect(frames).toContainEqual(["move", expect.objectContaining({ x: 104, y: 207 })]);
    expect(frames.at(-1)).toEqual(["up", expect.objectContaining({ x: 109, y: 206 })]);
    expect(fixture.tool.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(2);
    expect(fixture.tool).not.toHaveBeenCalledWith("drag", expect.anything());
    expect(pointer.waitForForegroundIdle).toHaveBeenCalledOnce();
    const overlay = fixture.tool.mock.calls.filter(([name]) => name === "move_cursor");
    expect(overlay.length).toBeLessThan(frames.length);
    expect(overlay[0][1]).toMatchObject({ scope: "window", x: 102, y: 203 });
    expect(overlay.at(-1)?.[1]).toMatchObject({ scope: "window", x: 109, y: 206 });
  } finally {
    fixture.close();
  }
});

test.each([false, true])(
  "multi-stroke paths recheck geometry after pen release (changed: %s)",
  async (change) => {
    let geometry = "original";
    const pointer = syntheticContact();
    pointer.send.mockImplementation((frame) => {
      if (frame === "up" && change) geometry = "moved";
      return true;
    });
    const fixture = nativeCompositeFixture(
      () => undefined,
      () => geometry,
      pointer,
    );
    try {
      await fixture.run({ action: "capture", mode: "vision" });
      const result = await fixture.run({
        action: "drag_path",
        paths: [
          [
            [2, 3],
            [4, 7],
          ],
          [
            [9, 6],
            [10, 14],
          ],
        ],
        path_style: "linear",
        speed_profile: "ease_in_out",
        delivery_mode: "foreground",
      });
      expect(result).toMatchObject({
        ok: !change,
        completed: change ? 1 : 2,
        total: 2,
        do_not_replay: true,
        verdict: { status: "unverified" },
        ...(change && { code: "window_geometry_changed", committed: "partial" }),
      });
      expect(pointer.dispatchPointer).toHaveBeenCalledTimes(change ? 1 : 2);
      expect(pointer.waitForForegroundIdle).toHaveBeenCalledOnce();
      expect(pointer.dispatchPointer.mock.calls.every(([, points]) => points[0].atMs === 0)).toBe(
        true,
      );
      expect(pointer.send.mock.calls.filter(([name]) => name === "up")).toHaveLength(
        change ? 1 : 2,
      );
    } finally {
      fixture.close();
    }
  },
);

test("uncertain pen contact cancels the active stroke and skips the rest of the path", async () => {
  const pointer = syntheticContact();
  pointer.send.mockImplementation((frame) => frame !== "move");
  const fixture = nativeCompositeFixture(() => undefined, undefined, pointer);
  try {
    await fixture.run({ action: "capture", mode: "vision" });
    const args = {
      action: "drag_path",
      path: threePoints,
      path_style: "segmented",
      delivery_mode: "foreground",
      capture_after: true,
    };
    await expect(fixture.run(args)).resolves.toMatchObject({
      ok: false,
      completed: 0,
      total: 2,
      do_not_replay: true,
      dispatched: true,
      committed: "partial",
      code: "pointer_injection_failed",
      verdict: { status: "unverified" },
    });
    expect(pointer.send.mock.calls.map(([frame]) => frame)).toEqual(["down", "move", "cancel"]);
    expect(pointer.dispatchPointer).toHaveBeenCalledOnce();
    expect(fixture.tool.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(2);
  } finally {
    fixture.close();
  }
});

test("background coordinate drag sends a held mouse path to the pinned child only", async () => {
  const pointer = syntheticContact(400);
  const recipient = { hwnd: 812, thread: 72, classAtom: 1000 };
  const post = vi.fn<WindowDragMessages["post"]>(() => true);
  const dispatchBackgroundPointer = vi.fn<NonNullable<PointerOptions["dispatchBackgroundPointer"]>>(
    async (pointerTarget, points, options) => {
      let time = 0;
      const addressed = createWindowDrag(
        {
          window: () => ({ geometry: pointerGeometry, foreground: 400 }),
          hit: () => true,
          activity: () => ({
            x: 25,
            y: 25,
            tick: 1,
            nowTick: 1000 + Math.floor(time),
            blocked: false,
          }),
          start: () => true,
          send: pointer.send,
          close: () => {},
        },
        {
          recipient: () => recipient,
          client: (_recipient, point) => ({ x: point.x - 100, y: point.y - 200 }),
          post,
          close: () => {},
        },
      );
      return runSyntheticPenPath(
        addressed,
        pointerTarget,
        points,
        options,
        () => time,
        async (ms) => {
          time += ms;
        },
        true,
      );
    },
  );
  const fixture = nativeCompositeFixture(() => undefined, undefined, {
    ...pointer,
    dispatchBackgroundPointer,
  });
  try {
    await fixture.run({ action: "capture", mode: "vision" });
    await expect(fixture.run(coordinateDrag)).resolves.toMatchObject({
      ok: true,
      path: "window_message",
      delivery_mode: "background",
      committed: "unproven",
      verdict: { status: "unverified" },
      do_not_replay: true,
    });
    expect(post.mock.calls[0]).toEqual([recipient, 0x201, 1, (3 << 16) | 2]);
    expect(post.mock.calls.at(-1)).toEqual([recipient, 0x202, 0, (7 << 16) | 4]);
    expect(
      post.mock.calls
        .slice(1, -1)
        .every(
          ([hwnd, message, buttons]) => hwnd === recipient && message === 0x200 && buttons === 1,
        ),
    ).toBe(true);
    expect(pointer.dispatchPointer).not.toHaveBeenCalled();
    expect(pointer.send).not.toHaveBeenCalled();
    expect(pointer.waitForForegroundIdle).not.toHaveBeenCalled();
    expect(fixture.tool).not.toHaveBeenCalledWith("drag", expect.anything());
    expect(fixture.tool).not.toHaveBeenCalledWith("bring_to_front", expect.anything());
  } finally {
    fixture.close();
  }
});

test("explicit background cannot activate an unsafe target or use a driver fallback", async () => {
  const pointer = syntheticContact(400);
  const dispatchBackgroundPointer = vi.fn<NonNullable<PointerOptions["dispatchBackgroundPointer"]>>(
    async () => ({ status: "refused", code: "background_unavailable" }),
  );
  const fixture = nativeCompositeFixture(() => undefined, undefined, {
    ...pointer,
    dispatchBackgroundPointer,
  });
  try {
    await fixture.run({ action: "capture", mode: "vision" });
    expect(await fixture.run({ ...coordinateDrag, delivery_mode: "background" })).toMatchObject({
      ok: false,
      code: "background_unavailable",
      dispatched: false,
      committed: "not_committed",
      verdict: { status: "refused" },
    });
    expect(dispatchBackgroundPointer).toHaveBeenCalledOnce();
    expect(pointer.dispatchPointer).not.toHaveBeenCalled();
    expect(pointer.send).not.toHaveBeenCalled();
    expect(pointer.waitForForegroundIdle).not.toHaveBeenCalled();
    expect(fixture.tool).not.toHaveBeenCalledWith("drag", expect.anything());
    expect(fixture.tool).not.toHaveBeenCalledWith("bring_to_front", expect.anything());
  } finally {
    fixture.close();
  }
});

test("foreground path respects idle and does not discard modifiers", async () => {
  const pointer = syntheticContact();
  const fixture = nativeCompositeFixture(() => undefined, undefined, pointer);
  try {
    const foreground = { action: "drag_path", path: threePoints, delivery_mode: "foreground" };
    expect(nativeCapabilities(foreground)).toEqual(["submit", "focus"]);
    expect(nativeCapabilities({ ...foreground, delivery_mode: "background" })).toEqual(["submit"]);
    expect(nativeActionPurpose(foreground)).toContain("空闲");
    await fixture.run({ action: "capture", mode: "vision" });
    await expect(fixture.run({ ...foreground, button: "right" })).resolves.toMatchObject({
      ok: false,
      code: "drag_path_unsupported",
    });
    await expect(fixture.run({ ...foreground, modifiers: ["ctrl"] })).resolves.toMatchObject({
      ok: false,
      code: "drag_path_unsupported",
    });
    pointer.waitForForegroundIdle.mockResolvedValue(false);
    await expect(fixture.run(foreground)).resolves.toMatchObject({
      ok: false,
      code: "foreground_busy",
      dispatched: false,
    });
    expect(pointer.dispatchPointer).not.toHaveBeenCalled();
  } finally {
    fixture.close();
  }
});

test("new pointer routes exclude OS-verified Chrome before and after a browser binding", async () => {
  const pointer = syntheticContact();
  const dispatchBackgroundPointer = vi.fn<NonNullable<PointerOptions["dispatchBackgroundPointer"]>>(
    async () => ({ status: "dispatched" }),
  );
  const other = { pid: target.pid + 1, window_id: target.window_id + 1 };
  const tool = vi.fn((name: string, args: Args) => {
    if (name === "list_windows") return { windows: [localWindow, { ...localWindow, ...other }] };
    if (name === "get_window_state")
      return { pid: args.pid, window_id: args.window_id, screenshot_base64: fixturePng };
    return { effect: "confirmed" };
  });
  const lookup = vi.fn<DailyVisualLookup>(() => undefined);
  const { native, close } = nativeDriverFixture(
    tool,
    async (pid, hwnd) => ({
      instance: `${pid}:${hwnd}`,
      context: "fixture",
      reusable: true,
      geometry: "fixture-geometry",
      label: pid === target.pid ? "Chrome.exe" : "fixture.exe",
    }),
    undefined,
    undefined,
    undefined,
    { ...pointer, dispatchBackgroundPointer },
  );
  async function call(args: Args, identity = target) {
    const stop = signal();
    args = { ...identity, ...args };
    const approved = await native.approvalBinding(args, stop, lookup);
    return JSON.parse((await native.call(args, stop, approved, vi.fn(), lookup)).text);
  }
  const capture = { action: "capture", mode: "vision" };
  const path = { action: "drag_path", path: threePoints, delivery_mode: "foreground" };
  try {
    await call(capture);
    await expect(call(path)).resolves.toMatchObject({ ok: false, code: "drag_path_unsupported" });
    await expect(call(coordinateDrag)).resolves.toMatchObject({
      ok: false,
      code: "background_unavailable",
    });
    expect(pointer.readPointerGeometry).not.toHaveBeenCalled();
    await expect(call({ ...coordinateDrag, delivery_mode: "foreground" })).resolves.toMatchObject({
      ok: true,
    });
    expect(tool).toHaveBeenCalledWith(
      "drag",
      expect.objectContaining({ ...target, delivery_mode: "foreground" }),
    );
    await call(capture, other);
    await expect(call(coordinateDrag, other)).resolves.toMatchObject({ path: "window_message" });
    expect(dispatchBackgroundPointer).toHaveBeenCalledOnce();
    lookup.mockImplementation((window) =>
      window.window_id === target.window_id ? { state: "unverified" } : undefined,
    );
    await call(capture);
    lookup.mockReturnValue(undefined);
    await expect(call(path)).resolves.toMatchObject({
      ok: false,
      code: "daily_page_capture_required",
    });
    await call(capture);
    await expect(call(path)).resolves.toMatchObject({ ok: false, code: "drag_path_unsupported" });
    expect(dispatchBackgroundPointer).toHaveBeenCalledOnce();
    expect(pointer.dispatchPointer).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

test.each(["drag", "drag_path", "sequence"])(
  "unsupported background %s is stopped before any input or readback is dispatched",
  async (action) => {
    const fixture = nativeCompositeFixture(() => undefined);
    try {
      await fixture.run({ action: "capture", mode: "vision" });
      const before = fixture.tool.mock.calls.length;
      const input =
        action === "sequence"
          ? { action, steps: [coordinateDrag, { action: "key", keys: "tab" }] }
          : action === "drag_path"
            ? {
                action,
                path: [
                  [2, 3],
                  [4, 7],
                  [9, 6],
                ],
                path_style: "segmented",
              }
            : coordinateDrag;
      const modes = [undefined, "background"];
      for (const delivery_mode of modes) {
        const result = await fixture.run({
          ...input,
          capture_after: true,
          ...(delivery_mode && { delivery_mode }),
        });
        expect(result).toMatchObject({
          ok: false,
          code: "background_unavailable",
          dispatched: false,
          committed: "not_committed",
          verdict: { status: "refused" },
        });
        if (delivery_mode === undefined)
          expect(result.verdict.guidance).toContain("separate foreground");
        else expect(JSON.stringify(result)).not.toContain("foreground");
        expect(result.do_not_replay).toBeUndefined();
      }
      expect(fixture.tool.mock.calls.slice(before)).toEqual([]);
    } finally {
      fixture.close();
    }
  },
);

test("a failed capture cannot reveal partial driver content or retain an older input frame", async () => {
  let outcome: Args = {};
  const tool = vi.fn((name: string): Args => {
    if (name === "list_windows") return { windows: [localWindow] };
    if (name !== "get_window_state") return {};
    return {
      ...target,
      screenshot_base64: fixturePng,
      elements: [{ element_index: 1, element_token: "fixture:1", label: "Fixture button" }],
      truncated: true,
      ...outcome,
    };
  });
  const { native, close } = nativeDriverFixture(tool, async () => undefined);
  const capture = { action: "capture", mode: "som", ...target };
  try {
    for (const failure of [
      { status: "refused" },
      { status: "failed" },
      { status: "error" },
      { ok: false },
      { success: false },
      { refusal: "access denied" },
    ]) {
      outcome = {};
      const truncated = await native.call(capture, signal());
      expect(truncated.image).toBeDefined();
      expect(JSON.parse(truncated.text)).toMatchObject({
        truncated: true,
        elements: [expect.objectContaining({ label: "Fixture button" })],
      });

      outcome = failure;
      const rejected = await native.call(capture, signal());
      expect(rejected.image).toBeUndefined();
      expect(rejected.screen).toBe("reset");
      expect(JSON.parse(rejected.text)).toMatchObject({ ok: false, code: "capture_failed" });
      expect(rejected.text).not.toContain("Fixture button");
      for (const address of [{ element: 1 }, { coordinate: [1, 1] }]) {
        const click = await native.call({ action: "click", ...target, ...address }, signal());
        expect(JSON.parse(click.text)).toMatchObject({ code: "input_target_required" });
      }
    }
    expect(tool).not.toHaveBeenCalledWith("click", expect.anything());
  } finally {
    close();
  }
});

test.each(["failed", "error"])(
  "preliminary focus with status %s stops before sending input",
  async (status) => {
    const tool = vi.fn((name: string, _args: Args): Args => {
      if (name === "list_windows") return { windows: [localWindow] };
      if (name === "get_window_state") return { ...target, elements: [] };
      if (name === "bring_to_front") return { status, code: "focus_failed" };
      return {};
    });
    const { call, close } = nativeDriverFixture(tool, async () => undefined);
    try {
      await call({ action: "capture", mode: "ax", ...target });
      expect(
        (
          await call({
            action: "type",
            ...target,
            text: "draft",
            delivery_mode: "foreground",
            bring_to_front: true,
          })
        ).result,
      ).toMatchObject({ ok: false, action: "bring_to_front", code: "focus_failed" });
      expect(tool).toHaveBeenLastCalledWith("bring_to_front", expect.objectContaining(target));
      expect(tool).not.toHaveBeenCalledWith("type_text", expect.anything());
      expect((await call({ action: "key", ...target, keys: "tab" })).result).toMatchObject({
        code: "input_target_required",
      });
    } finally {
      close();
    }
  },
);

test("confirmed preliminary focus survives an uncertain input receipt without exposing driver data", async () => {
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "bring_to_front") return { effect: "confirmed", message: "private focus data" };
    if (tool === "type_text")
      return { status: "failed", code: "delivery_unknown", committed: "unknown" };
  });
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    const markDispatched = vi.fn();
    const before = fixture.tool.mock.calls.length;
    const result = await fixture.run(
      { action: "type", text: "draft", delivery_mode: "foreground", bring_to_front: true },
      signal(),
      vi.fn(),
      markDispatched,
    );
    expect(result).toMatchObject({
      ok: false,
      action: "type",
      code: "delivery_unknown",
      committed: "unknown",
      verdict: { status: "unverified" },
      preliminary_focus: { status: "confirmed" },
      do_not_replay: true,
    });
    expect(result).not.toHaveProperty("dispatched", false);
    expect(JSON.stringify(result)).not.toContain("private focus data");
    expect(markDispatched).toHaveBeenCalledTimes(2);
    expect(fixture.tool.mock.calls.slice(before).map(([name]) => name)).toEqual([
      "bring_to_front",
      "type_text",
    ]);
  } finally {
    fixture.close();
  }
});

test("native omission keeps the latest control binding and a failed capture after focus breaks image continuity", async () => {
  let revision = 0;
  const tool = vi.fn((name: string, args: Args): Args => {
    if (name === "list_windows") return queryFixtureWindows(args, [localWindow, sibling]);
    if (name !== "get_window_state") return {};
    if (args.window_id === sibling.window_id) return {}; // Focus succeeded, but this window's capture did not.
    const index = ++revision;
    return {
      ...target,
      ui_tree_revision: index,
      screenshot_base64: fixturePng,
      elements: [
        { element_index: index, element_token: `fixture:${index}`, label: `Control ${index}` },
      ],
    };
  });
  const { native, close } = nativeDriverFixture(tool, async (_pid, window) => ({
    instance: String(window),
    context: "test document",
    label: "Fixture",
    reusable: true,
  }));
  const threadId = "fixture-thread";
  const turnId = "fixture-turn";
  const name = "computer_use";
  const turn = createDesktopToolTurn(threadId, new Set([name]), (request, abort) => {
    request.computerRecipient = { id: "model", label: "Model", sessionId: "connection" };
    return native.call(request.arguments as Args, abort);
  });
  turn.bind(turnId);
  let count = 0;
  const call = async (args: Args) => {
    const id = `call-${++count}`;
    const result = await turn.request(
      { threadId, turnId, tool: name, callId: id, arguments: args },
      signal(),
    );
    turn.complete(threadId, turnId, {
      id,
      type: "dynamicToolCall",
      tool: name,
      status: "completed",
      ...result,
    });
    return {
      image: result.contentItems[1]?.imageUrl,
      text: JSON.parse(result.contentItems[0].text),
    };
  };
  try {
    const capture = { action: "capture", mode: "som", ...target };
    const original = await call(capture);
    expect(original.image).toMatch(/^data:image\/png;base64,/);
    expect(await call(capture)).toMatchObject({
      image: undefined,
      text: {
        screen_unchanged: true,
        elements: [{ index: 2, label: "Control 2" }],
      },
    });
    expect((await call({ action: "set_value", element: 2, value: "Example" })).text.ok).toBe(true);
    expect(tool).toHaveBeenLastCalledWith(
      "set_value",
      expect.objectContaining({
        element_token: "fixture:2",
        ui_tree_revision: 2,
      }),
    );
    expect(
      await call({
        action: "focus_app",
        app: sibling.app_name,
        pid: sibling.pid,
        window_id: sibling.window_id,
        capture_after: true,
        mode: "som",
      }),
    ).toMatchObject({
      image: undefined,
      text: { ok: true, followup_capture_error: { code: "window_identity_mismatch" } },
    });
    expect((await call(capture)).image).toBe(original.image);
  } finally {
    turn.close();
    close();
  }
});

test("the current daily Chrome route permits one-shot readback and cannot turn an unverified tab into an input frame", async () => {
  let context = "Chrome initial title";
  let changeDuringCapture = false;
  const chrome = { ...localWindow, app_name: "chrome.exe" };
  const lookup: DailyVisualLookup = (window) =>
    window.pid === target.pid && window.window_id === target.window_id
      ? { state: "unverified" }
      : undefined;
  const tool = vi.fn((name: string): Args => {
    if (name === "list_windows") return { windows: [chrome] };
    if (name === "get_window_state" && changeDuringCapture) context = "Chrome changed title";
    return {
      ...target,
      screenshot_base64: fixturePng,
    };
  });
  const { native, close } = nativeDriverFixture(tool, async () => ({
    instance: "test-chrome-instance",
    context,
    label: "chrome.exe",
    reusable: false,
  }));
  const run = async (args: Args) => {
    const abort = signal();
    const binding = await native.approvalBinding(args, abort, lookup);
    expect(binding?.sessionScope).toBeUndefined();
    expect(binding?.target.contextId).toBeUndefined();
    return native.call(args, abort, binding, undefined, lookup);
  };
  try {
    const withoutIds = await run({ action: "capture", app: "Chrome", mode: "vision" });
    expect(JSON.parse(withoutIds.text)).toMatchObject({ code: "daily_page_identity_required" });
    expect(withoutIds.image).toBeUndefined();
    const visual = await run({ action: "capture", ...target, mode: "vision" });
    expect(visual.image).toBeDefined();
    expect(visual.screen).toBe("reset");
    expect(JSON.parse(visual.text)).toMatchObject({
      page_input: "observation_only",
      addressing: { element: false, coordinate: false },
      replaces_previous_observation: true,
    });
    const click = await run({ action: "click", ...target, coordinate: [3, 7] });
    expect(JSON.parse(click.text)).toMatchObject({ code: "daily_page_capture_required" });
    const calls = tool.mock.calls.map(([name]) => name);
    expect(calls.filter((name) => name === "get_window_state")).toHaveLength(1);
    expect(calls).not.toContain("click");
    changeDuringCapture = true;
    const changed = await run({ action: "capture", ...target, mode: "vision" });
    expect(JSON.parse(changed.text)).toMatchObject({ code: "daily_page_changed" });
    expect(changed.image).toBeUndefined();
  } finally {
    close();
  }
});

test("daily Chrome discards mismatched screenshots and consumes verified observations on input", async () => {
  let pageVisible = true;
  let changeDuring: "capture" | "transient capture" | "focus" | "focus authorization" | undefined;
  let approvalExpired = false;
  let authorized = false;
  const page: DailyVisualPage = {
    state: "confirmed",
    generation: "test-page-1",
    instance: "test-chrome-instance",
    url: "https://example.test/play",
    matchesCapture: (state) => state.window_title !== "A different page",
    revalidate: vi.fn(async (_signal, guard) => {
      guard();
      if (approvalExpired) throw new DesktopToolError("computer_authorization_expired");
      if (!pageVisible) throw new Error("Selected document changed");
    }),
  };
  const lookup: DailyVisualLookup = (window) =>
    window.window_id === target.window_id ? page : undefined;
  let clickResult: Args = { effect: "confirmed" };
  let typeResult: Args = {};
  const chrome = { ...localWindow, app_name: "chrome.exe" };
  const tool = vi.fn((name: string): Args => {
    if (name === "list_windows") return { windows: [chrome] };
    if (name === "get_window_state") {
      if (changeDuring === "capture") pageVisible = false;
      return {
        ...target,
        ...(changeDuring === "transient capture" && { window_title: "A different page" }),
        screenshot_base64:
          "iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=",
      };
    }
    if (name === "bring_to_front" && changeDuring === "focus") {
      pageVisible = false;
      return { private_driver_detail: "private focus evidence" };
    }
    if (name === "bring_to_front" && changeDuring === "focus authorization") approvalExpired = true;
    if (name === "click") return clickResult;
    if (name === "type_text") return typeResult;
    return {};
  });
  const { native, close } = nativeDriverFixture(tool, async () => ({
    instance: page.instance,
    context: "Window title is not page identity",
    label: "chrome.exe",
    reusable: false,
  }));
  const guard = () => expect(authorized).toBe(true);
  const run = async (args: Args) => {
    authorized = false;
    const checks = vi.mocked(page.revalidate).mock.calls.length;
    const lifetime = signal();
    const approval = await native.approvalBinding(args, lifetime, lookup);
    await approval?.revalidate();
    expect(page.revalidate).toHaveBeenCalledTimes(checks);
    authorized = true;
    const result = await native.call(args, lifetime, approval, guard, lookup);
    return { text: JSON.parse(result.text), image: result.image, screen: result.screen };
  };
  const capture = { action: "capture", mode: "vision", ...target };
  const click = { action: "click", coordinate: [3, 7], ...target };
  const type = { action: "type", text: "abc", ...target };
  try {
    expect((await run(capture)).image).toBeDefined();
    pageVisible = false;
    const capturesBefore = tool.mock.calls.filter(([name]) => name === "get_window_state").length;
    expect(await run(capture)).toMatchObject({
      text: { code: "daily_page_changed" },
      image: undefined,
      screen: "reset",
    });
    expect(tool.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(
      capturesBefore,
    );
    pageVisible = true;
    changeDuring = "transient capture";
    expect(await run(capture)).toMatchObject({
      text: { code: "daily_page_changed" },
      image: undefined,
      screen: "reset",
    });
    changeDuring = "capture";
    expect(await run(capture)).toMatchObject({
      text: { code: "daily_page_changed" },
      image: undefined,
      screen: "reset",
    });
    expect((await run(click)).text).toMatchObject({ code: "daily_page_capture_required" });

    changeDuring = undefined;
    pageVisible = true;
    expect((await run(capture)).image).toBeDefined();
    const beforePreflight = tool.mock.calls.length;
    const missingWindow = native.preflight({ action: "type", text: "example" }, lookup);
    expect(JSON.parse(missingWindow!.text)).toMatchObject({ code: "daily_page_identity_required" });
    expect(tool.mock.calls).toHaveLength(beforePreflight);

    changeDuring = "focus";
    const foreground = { ...click, bring_to_front: true, delivery_mode: "foreground" };
    const blockedAfterFocus = await run({ ...foreground, capture_after: true, mode: "vision" });
    expect(blockedAfterFocus).toMatchObject({
      text: {
        code: "daily_page_changed",
        verdict: { status: "refused" },
        preliminary_focus: { status: "unverified" },
        dispatched: false,
        committed: "not_committed",
        do_not_replay: true,
      },
      image: undefined,
      screen: "reset",
    });
    expect(JSON.stringify(blockedAfterFocus.text)).not.toContain("private focus evidence");
    expect(tool).toHaveBeenLastCalledWith("bring_to_front", expect.objectContaining(target));
    expect(tool.mock.calls.map(([name]) => name)).not.toContain("click");

    changeDuring = undefined;
    pageVisible = true;
    expect((await run(capture)).image).toBeDefined();
    expect((await run({ action: "scroll", direction: "down", ...target })).text).toMatchObject({
      ok: true,
    });
    const consumed = native.preflight({ action: "type", text: "example", ...target }, lookup);
    expect(JSON.parse(consumed!.text)).toMatchObject({ code: "daily_page_capture_required" });
    expect(tool.mock.calls.map(([name]) => name)).not.toContain("type_text");

    expect((await run(capture)).image).toBeDefined();
    expect((await run({ action: "type", text: "example", ...target })).text).toMatchObject({
      ok: true,
      verdict: { status: "unverified" },
    });
    expect(tool).toHaveBeenLastCalledWith(
      "type_text",
      expect.objectContaining({ ...target, text: "example" }),
    );
    expect((await run(capture)).image).toBeDefined();
    typeResult = {
      status: "refused",
      effect: "refused",
      committed: "not_committed",
      delivered_chars: 0,
      requested_chars: 3,
      code: "input_refused",
      reason_code: "background_unavailable",
      verified: false,
      path: "uia",
      degraded: true,
      delivery_mode: "foreground",
      escalation: { recommended: "foreground", internal_fields: "omit" },
    };
    const refused = (await run({ ...type, delivery_mode: "background" })).text;
    expect(refused).toMatchObject({
      ok: false,
      effect: "unverifiable",
      committed: "not_committed",
      delivered_chars: 0,
      requested_chars: 3,
      code: "background_route_unverified",
      reason_code: "background_unavailable",
      path: "foreground",
      degraded: true,
      requested_delivery_mode: "background",
      delivery_mode: "foreground",
      verdict: { status: "unverified" },
      do_not_replay: true,
    });
    expect(refused.escalation).toBeUndefined();
    expect((await run(capture)).image).toBeDefined();
    clickResult = { effect: "unverifiable", escalation: { recommended: "foreground" } };
    expect((await run(click)).text).toMatchObject({
      ok: true,
      verdict: {
        status: "unverified",
        recommended: "capture",
        guidance: expect.stringContaining("Do not repeat"),
      },
    });
    expect((await run(capture)).image).toBeDefined();
    typeResult = {
      status: "refused",
      effect: "refused",
      committed: "not_committed",
      delivered_chars: 1,
      requested_chars: 3,
    };
    expect((await run(type)).text).toMatchObject({
      ok: false,
      committed: "not_committed",
      delivered_chars: 1,
      requested_chars: 3,
      verdict: { status: "unverified", recommended: "capture" },
    });
    expect((await run(capture)).image).toBeDefined();
    clickResult = { effect: "confirmed", verified: false };
    expect((await run(click)).text).toMatchObject({
      ok: true,
      verified: false,
      verdict: { status: "unverified", recommended: "capture" },
    });
    expect(tool.mock.calls.filter(([name]) => name === "click")).toHaveLength(2);

    expect((await run(capture)).image).toBeDefined();
    changeDuring = "focus authorization";
    await expect(run(foreground)).rejects.toMatchObject({ code: "computer_authorization_expired" });
    expect(tool).toHaveBeenLastCalledWith("bring_to_front", expect.objectContaining(target));
    expect(tool.mock.calls.filter(([name]) => name === "click")).toHaveLength(2);
  } finally {
    close();
  }
});

const driverPath = process.env.CODEXBUN_HERMES_NATIVE_TEST_DRIVER;
const driverVersion = process.env.CODEXBUN_HERMES_NATIVE_TEST_VERSION;
test.runIf(process.platform === "win32" && !!driverPath && !!driverVersion)(
  "admits the real driver's individual MCP tools before attempting native input",
  async () => {
    await probeCuaDriver(driverPath!, driverVersion!, AbortSignal.timeout(20_000));
  },
  25_000,
);
test.runIf(process.platform === "win32" && !!driverPath)(
  "cua-driver observes a synthetic WinForms window and delivers input to that same target",
  async () => {
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = 'CodexBun Hermes Native Fixture'
$form.Width = 470
$form.Height = 280
$form.TopMost = $true
$field = New-Object Windows.Forms.TextBox
$field.AccessibleName = 'Fixture input'
$field.Text = 'Before Hermes'
$field.Left = 20
$field.Top = 20
$field.Width = 240
$form.Controls.Add($field)
$button = New-Object Windows.Forms.Button
$button.AccessibleName = 'Fixture visual button'
$button.Text = 'Click fixture'
$button.Left = 35
$button.Top = 90
$button.Width = 140
$button.Height = 70
$button.BackColor = [Drawing.Color]::DarkBlue
$button.Add_Click({ $button.BackColor = [Drawing.Color]::SandyBrown; $field.Text = 'Fixture visually changed' })
$field.Add_TextChanged({
  $button.AccessibleName = switch -CaseSensitive ($field.Text) {
    'After Hermes' { 'Fixture input received' }
    'Fixture visually changed' { 'Fixture click received' }
    default { 'Fixture unexpected input' }
  }
})
$form.Controls.Add($button)
$form.Add_Shown({ [Console]::WriteLine($form.Handle.ToInt64()) })
[Windows.Forms.Application]::Run($form)
`;
    const fixture = spawn(
      "powershell.exe",
      ["-NoProfile", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { windowsHide: false, stdio: ["ignore", "pipe", "pipe"] },
    );
    const native = createNativeSession({ resolveDriver: async () => driverPath! });
    const lines = createInterface({ input: fixture.stdout });
    fixture.stderr.resume();
    try {
      const hwnd = await new Promise<number>((resolve, reject) => {
        const deadline = setTimeout(
          () => reject(new Error("Synthetic window did not open")),
          10_000,
        );
        lines.once("line", (line) => {
          clearTimeout(deadline);
          resolve(Number(line));
        });
        fixture.once("error", (err) => {
          clearTimeout(deadline);
          reject(err);
        });
        fixture.once("exit", () => {
          clearTimeout(deadline);
          reject(new Error("Synthetic window exited"));
        });
      });
      expect(hwnd).toBeGreaterThan(0);
      const list = await native.call(
        { action: "list_windows", pid: fixture.pid },
        AbortSignal.timeout(30_000),
      );
      const listed: { windows: { window_id: number; pid: number; title: string }[] } = JSON.parse(
        list.text,
      );
      const target = listed.windows.find((row) => row.title === "CodexBun Hermes Native Fixture");
      expect(target).toBeDefined();
      const ids = { pid: target!.pid, window_id: target!.window_id };
      async function capture(mode: "ax" | "som" | "vision") {
        const done = new AbortController();
        try {
          return await native.call(
            { action: "capture", ...ids, mode },
            AbortSignal.any([done.signal, AbortSignal.timeout(30_000)]),
          );
        } finally {
          // The turn controller releases the call's signal as soon as it has its observation.
          done.abort();
        }
      }
      const ax = await capture("ax");
      expect(ax.text).toContain("Fixture input");
      expect(ax.image).toBeUndefined();
      const vision = await capture("vision");
      expect(vision.image).toMatch(/^data:image\/png;base64,/);
      const som = await capture("som");
      expect(som.text).toContain("Fixture input");
      expect(som.image).toMatch(/^data:image\/png;base64,/);
      expect(som.image).not.toBe(vision.image);
      expect(JSON.parse(vision.text)).toMatchObject({ mode: "vision", elements: [] });
      const inputData: { elements: { index: number; label: string }[] } = JSON.parse(som.text);
      const element = inputData.elements.find((entry) =>
        entry.label.includes("Fixture input"),
      )?.index;
      expect(element).toBeDefined();
      const mismatch = await native.call(
        {
          action: "set_value",
          ...ids,
          window_id: ids.window_id + 1,
          element,
          value: "Wrong window",
        },
        signal(),
      );
      expect(JSON.parse(mismatch.text)).toMatchObject({ ok: false, code: "input_target_mismatch" });
      const updated = await native.call(
        {
          action: "set_value",
          ...ids,
          element,
          value: "After Hermes",
          capture_after: true,
          mode: "ax",
        },
        AbortSignal.timeout(30_000),
      );
      expect(updated.image).toBeUndefined();
      expect(JSON.parse(updated.text)).toMatchObject({ ok: true, action: "set_value", mode: "ax" });
      // Older drivers can omit the password flag. Verify the fixture's own state
      // independently of whether the host can safely expose the edit value.
      function expectFixtureState(snapshot: string, label: string, value: string) {
        const rows: { role: string; label: string; value?: string }[] =
          JSON.parse(snapshot).elements;
        expect(rows).toContainEqual(expect.objectContaining({ role: "Button", label }));
        const field = rows.find((row) => row.role === "Edit" && row.label === "Fixture input");
        expect(field).toBeDefined();
        if (field?.value !== undefined) expect(field.value).toBe(value);
      }
      expectFixtureState(updated.text, "Fixture input received", "After Hermes");
      expectFixtureState((await capture("ax")).text, "Fixture input received", "After Hermes");
      const before = await capture("vision");
      // The fixture defines the button location, so drive pixels without reading an AX element token.
      const { width } = JSON.parse(before.text) as { width: number };
      const scale = width / 455;
      const click = await native.call(
        { action: "click", ...ids, coordinate: [Math.round(100 * scale), Math.round(155 * scale)] },
        AbortSignal.timeout(15_000),
      );
      expect(JSON.parse(click.text)).toMatchObject({ ok: true, action: "click" });
      const after = await capture("vision");
      expect(after.image).toMatch(/^data:image\/png;base64,/);
      expect(after.image).not.toBe(before.image);
      expectFixtureState(
        (await capture("ax")).text,
        "Fixture click received",
        "Fixture visually changed",
      );
    } finally {
      native.close();
      lines.close();
      fixture.kill();
    }
  },
  120_000,
);

const launchTest = process.env.CODEXBUN_HERMES_NATIVE_TEST_LAUNCH === "1";
test.runIf(process.platform === "win32" && !!driverPath && launchTest)(
  "launches Character Map by its catalog name and captures its exact window by the same name",
  async () => {
    const native = createNativeSession({ resolveDriver: async () => driverPath! });
    let ownedPid: number | undefined;
    try {
      const call = (args: Record<string, unknown>) =>
        native.call(args, AbortSignal.timeout(25_000));
      const app = "Character Map";
      const before = JSON.parse((await call({ action: "list_apps", app })).text);
      expect(before.apps).toEqual([
        expect.objectContaining({
          kind: "desktop",
          running: false,
          publisher_identity: "charmap.exe",
        }),
      ]);
      const result = JSON.parse((await call({ action: "launch_app", app })).text);
      if (result.launched === true && typeof result.pid === "number") ownedPid = result.pid;
      expect(result).toMatchObject({
        ok: true,
        action: "launch_app",
        launched: true,
        reused_existing: false,
        verified: true,
      });
      expect(result.windows).toHaveLength(1);
      expect(result.windows[0]).toEqual({ pid: ownedPid, window_id: expect.any(Number) });
      const { pid, window_id } = result.windows[0];
      const selector = { app, pid, window_id };
      const observed = await call({ action: "capture", ...selector, mode: "ax" });
      expect(observed.image).toBeUndefined();
      const ax = JSON.parse(observed.text);
      expect(ax).toMatchObject({ mode: "ax", pid, window_id, window_title: expect.any(String) });
      expect(ax.window_title).not.toBe("");
      const expectedTitle = process.env.CODEXBUN_HERMES_NATIVE_TEST_WINDOW_TITLE;
      if (expectedTitle) expect(ax.window_title).toBe(expectedTitle);
      const visual = await call({ action: "capture", ...selector, mode: "vision" });
      expect(visual.image).toMatch(/^data:image\/png;base64,/);
      expect(JSON.parse(visual.text)).toMatchObject({
        mode: "vision",
        pid,
        window_id,
        window_title: ax.window_title,
        width: expect.any(Number),
        height: expect.any(Number),
        elements: [],
      });
      const listed = JSON.parse((await call({ action: "list_windows", ...selector })).text);
      expect(listed.windows).toEqual([
        expect.objectContaining({ pid, window_id, title: ax.window_title }),
      ]);
      expect(JSON.parse((await call({ action: "launch_app", app })).text)).toMatchObject({
        ok: true,
        launched: false,
        reused_existing: true,
        pid,
        windows: [{ pid, window_id }],
      });
    } finally {
      native.close();
      if (ownedPid) {
        try {
          process.kill(ownedPid);
        } catch {
          /* The launched test utility already exited. */
        }
      }
    }
  },
  90_000,
);

test("native approval binds implicit capture to the observed window and rejects a replacement with reused IDs", async () => {
  const tool = vi.fn((name: string, args: Args) =>
    name === "list_windows"
      ? queryFixtureWindows(args, [localWindow, sibling])
      : { ...target, elements: [] },
  );
  let verified = {
    instance: "process start and window",
    context: "original document",
    label: "example.exe",
    reusable: true,
  };
  const verify = vi.fn(async () => verified);
  const { call, close, native } = nativeDriverFixture(tool, verify);
  try {
    const initial = { action: "capture", mode: "ax", ...target };
    const implicit = { action: "capture", mode: "ax" };
    expect(await native.approvalBinding(implicit, signal())).toBeUndefined();
    await call(initial);
    const binding = await native.approvalBinding(implicit, signal());
    expect(binding?.target.label).toContain(`HWND ${target.window_id}`);
    expect(binding?.target.label).not.toContain("original document");
    expect(binding?.target.contextId).toContain("original document");
    expect(binding?.sessionScope).toBe(
      (await native.approvalBinding(initial, signal()))?.sessionScope,
    );
    expect(verify).toHaveBeenLastCalledWith(target.pid, target.window_id);
    expect((await native.call(implicit, signal(), binding)).text).toContain(localWindow.title);
    verified = { ...verified, context: "different document" };
    await expect(binding!.revalidate()).rejects.toMatchObject({ code: "changed" });
    verified = { ...verified, instance: "replacement process", context: "original document" };
    expect((await native.approvalBinding(initial, signal()))?.sessionScope).not.toBe(
      binding?.sessionScope,
    );
    tool.mockClear();
    await expect(native.call(implicit, signal(), binding)).rejects.toMatchObject({
      code: "changed",
    });
    expect(tool).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

test("native discovery keys follow the actual discovery action and filters", () => {
  const native = createNativeSession({ resolveDriver: async () => "unneeded" });
  const scope = (args: Args) => native.discoveryScope(args);
  expect(scope({ action: "list_apps", app: " Chrome " })).toBe(
    scope({ action: "list_apps", app: "chrome" }),
  );
  expect(scope({ action: "list_apps", app: "chrome", pid: 1 })).not.toBe(
    scope({ action: "list_apps", app: "chrome" }),
  );
  expect(scope({ action: "list_apps", app: "chrome" })).not.toBe(
    scope({ action: "list_windows", app: "chrome" }),
  );
  expect(scope({ action: "list_windows", app: "Chrome" })).not.toBe(
    scope({ action: "list_windows", app: "Google Chrome" }),
  );
  expect(scope({ action: "list_windows", ...target })).not.toBe(
    scope({ action: "list_windows", pid: target.pid, window_id: sibling.window_id }),
  );
  expect(scope({ action: "launch_app", app: "Chrome" })).toBeUndefined();
});

test("fails closed on an unverifiable pinned window and discards the old input frame", async () => {
  const identity = {
    instance: "window-1",
    context: "title",
    label: "Notepad",
    reusable: true,
    windowClass: "Notepad",
  };
  let verified: typeof identity | undefined = identity;
  const fixture = nativeDriverFixture(
    (name) => {
      if (name === "list_windows") return { windows: [localWindow] };
      if (name === "get_window_state")
        return {
          ...target,
          elements: [{ element_index: 1, element_token: "cap:1", role: "button" }],
        };
      return {};
    },
    async () => verified,
  );
  try {
    await expect(
      fixture.native.approvalBinding({ action: "capture", app: "charmap.exe" }, signal()),
    ).resolves.toBeUndefined();
    expect(
      (await fixture.call({ action: "capture", mode: "ax", app: "charmap.exe" })).result,
    ).toMatchObject(target);
    verified = undefined;
    await expect(
      fixture.native.approvalBinding({ action: "click", element: 1 }, signal()),
    ).rejects.toMatchObject({ code: "changed" });
    verified = identity;
    expect(
      JSON.parse(fixture.native.preflight({ action: "click", element: 1 })!.text),
    ).toMatchObject({ code: "input_target_required" });
    expect(
      (await fixture.call({ action: "capture", mode: "ax", app: "charmap.exe" })).result,
    ).toMatchObject(target);
    verified = { ...identity, instance: "window-reused" };
    await expect(
      fixture.native.approvalBinding({ action: "capture", ...target, mode: "ax" }, signal()),
    ).rejects.toMatchObject({ code: "changed" });
  } finally {
    fixture.close();
  }
});

test("projects a JSON-RPC input failure and supports a fresh read without replaying the input", async () => {
  const secret = "secret-driver-diagnostic";
  const replies = vi.fn((name: string) => {
    if (name === "click")
      return { error: { code: -32001, message: secret, data: { value: secret } } };
    return {
      result: {
        structuredContent:
          name === "list_windows"
            ? { windows: [localWindow] }
            : {
                ...target,
                elements: [{ element_index: 1, element_token: "cap:1", role: "button" }],
              },
      },
    };
  });
  const fixture = nativeDriverFixture(() => ({}), undefined, replies);
  try {
    const capture = { action: "capture", mode: "ax", app: "charmap.exe" };
    await fixture.call(capture);
    const failed = await fixture.call({ action: "click", element: 1 });
    expect(failed.result).toMatchObject({
      ok: false,
      code: "driver_failed",
      verdict: { status: "unverified" },
    });
    expect(JSON.stringify(failed.result)).not.toContain(secret);
    expect((await fixture.call(capture)).result).toMatchObject(target);
    expect(replies.mock.calls.filter(([name]) => name === "click")).toHaveLength(1);
  } finally {
    fixture.close();
  }
});

test.each(["input reply", "follow-up capture"] as const)(
  "recovers from driver exit during %s without replaying a click",
  async (drop) => {
    let clicked = false;
    let dropped = false;
    const replies = vi.fn((name: string) => {
      if (name === "click") {
        clicked = true;
        if (drop === "input reply") return null;
        return { result: { structuredContent: { verified: true } } };
      }
      if (name === "get_window_state" && clicked && !dropped && drop === "follow-up capture") {
        dropped = true;
        return null;
      }
      return {
        result: {
          structuredContent:
            name === "list_windows"
              ? { windows: [localWindow] }
              : {
                  ...target,
                  elements: [{ element_index: 1, element_token: "cap:1", role: "button" }],
                },
        },
      };
    });
    const fixture = nativeDriverFixture(() => ({}), undefined, replies);
    try {
      const capture = {
        action: "capture",
        mode: "ax",
        app: "charmap.exe",
        delivery_mode: "background",
      };
      await fixture.call(capture);
      const { result } = await fixture.call({
        action: "click",
        element: 1,
        capture_after: true,
        delivery_mode: "background",
        mode: "ax",
      });
      if (drop === "input reply") {
        expect(result).toMatchObject({
          ok: false,
          code: "delivery_unknown",
          verdict: { status: "unverified" },
          do_not_replay: true,
        });
        expect(result).not.toHaveProperty("elements");
        expect(result).not.toHaveProperty("addressing");
        expect(replies.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(1);
      } else {
        expect(result).toMatchObject({
          ok: true,
          verdict: { status: "confirmed" },
          followup_capture_error: { code: "capture_failed" },
        });
      }
      expect((await fixture.call({ action: "click", element: 1 })).result).toMatchObject({
        code: "input_target_required",
      });
      expect((await fixture.call(capture)).result).toMatchObject(target);
      expect(replies.mock.calls.filter(([name]) => name === "click")).toHaveLength(1);
      expect(replies.mock.calls.map(([name]) => name)).not.toContain("bring_to_front");
    } finally {
      fixture.close();
    }
  },
);

test.each(["launch reply", "window readback", "capture transport", "invalid screenshot"] as const)(
  "preserves launch evidence and blocks replay after %s failure",
  async (failure) => {
    const app = "Character Map";
    const executable = "C:\\Windows\\System32\\charmap.exe";
    const badPng = Buffer.from(fixturePng, "base64");
    badPng.writeUInt32BE(1601, 16);
    let dropped = false;
    const recoveredWindow = { ...localWindow, pid: target.pid + 1, app_name: "charmap.exe" };
    const replies = vi.fn((name: string, args: Args) => {
      const drop =
        failure === "launch reply"
          ? "launch_app"
          : failure === "window readback"
            ? "list_windows"
            : failure === "capture transport"
              ? "get_window_state"
              : undefined;
      if (name === drop && !dropped) {
        dropped = true;
        return null;
      }
      const structuredContent =
        name === "list_apps"
          ? {
              apps: [
                { name: app, kind: "desktop", bundle_id: executable, launch_path: executable },
              ],
            }
          : name === "launch_app"
            ? { ...target, windows: [localWindow] }
            : name === "list_windows"
              ? { windows: [args.app === "charmap.exe" ? recoveredWindow : localWindow] }
              : { ...target, screenshot_base64: badPng.toString("base64") };
      return { result: { structuredContent } };
    });
    const fixture = nativeDriverFixture(() => ({}), undefined, replies);
    try {
      const launch = { action: "launch_app", app, capture_after: true, mode: "vision" };
      const { result } = await fixture.call(launch);
      expect(
        (await fixture.call({ action: "list_windows", pid: target.pid })).result,
      ).toMatchObject({ count: 1 });
      expect((await fixture.call(launch)).result).toMatchObject({
        code: "launch_already_requested",
      });
      expect(replies.mock.calls.filter(([name]) => name === "launch_app")).toHaveLength(1);
      if (failure === "launch reply" || failure === "window readback") {
        const code = failure === "launch reply" ? "delivery_unknown" : "launch_window_unverified";
        expect(result).toMatchObject({
          code,
          verdict: { status: "unverified", guidance: expect.stringContaining("and omit pid") },
          launch_requested: true,
          do_not_replay: true,
          read_only_lookup: { action: "list_windows", app: "charmap.exe" },
        });
        expect(result).not.toHaveProperty("windows");
        expect((await fixture.call(result.read_only_lookup)).result).toMatchObject({
          count: 1,
          windows: [{ pid: recoveredWindow.pid, app_name: "charmap.exe" }],
        });
        if (failure === "window readback") expect(result.pid).toBe(target.pid);
      } else {
        const code =
          failure === "invalid screenshot" ? "computer_screenshot_invalid" : "capture_failed";
        expect(result).toMatchObject({
          ok: true,
          windows: [target],
          verdict: { status: "confirmed" },
          followup_capture_error: { code },
        });
      }
    } finally {
      fixture.close();
    }
  },
);

test("drag can get a fresh frame in the same call, and a drag without readback consumes its frame", async () => {
  const tool = vi.fn((name: string): Args => {
    if (name === "list_windows") return { windows: [localWindow] };
    if (name === "get_window_state") return { ...target, screenshot_base64: fixturePng };
    if (name === "drag") return { verified: true, effect: "confirmed", committed: "committed" };
    return {};
  });
  const { native, close } = nativeDriverFixture(tool, async () => ({
    instance: "fixture-instance",
    context: "fixture",
    label: "fixture.exe",
    reusable: true,
    geometry: "fixture-geometry",
  }));
  const call = async (args: Args) => {
    const stop = signal();
    const approved = await native.approvalBinding(args, stop);
    const observation = await native.call(args, stop, approved, vi.fn());
    return { image: observation.image, result: JSON.parse(observation.text) };
  };
  const capture = { action: "capture", mode: "vision", ...target };
  const drag = {
    action: "drag",
    from_coordinate: [1, 2],
    to_coordinate: [3, 4],
    delivery_mode: "foreground",
    ...target,
  };
  const relevant = () =>
    tool.mock.calls
      .map(([name]) => name)
      .filter((name) => name === "drag" || name === "get_window_state");
  try {
    expect((await call(capture)).image).toBeDefined();
    expect(await call({ ...drag, mode: "vision", capture_after: true })).toMatchObject({
      image: expect.stringMatching(/^data:image\/png;base64,/),
      result: { action: "drag", verdict: { status: "confirmed" } },
    });
    expect(relevant()).toEqual(["get_window_state", "drag", "get_window_state"]);
    expect((await call(drag)).result).toMatchObject({ verdict: { status: "confirmed" } });
    expect((await call(drag)).result).toMatchObject({ code: "stale_frame" });
    expect(relevant()).toEqual(["get_window_state", "drag", "get_window_state", "drag"]);
  } finally {
    close();
  }
});

test.each([
  { action: "drag", scenario: "readback" },
  { action: "drag", scenario: "without capture_after" },
  { action: "drag", scenario: "window changed" },
])(
  "uncertain $action stops input and respects readback bounds ($scenario)",
  async ({ action, scenario }) => {
    let context = "fixture";
    const tool = vi.fn((name: string): Args => {
      if (name === "list_windows") return { windows: [localWindow] };
      if (name === "get_window_state") return { ...target, screenshot_base64: fixturePng };
      if (name === "drag") {
        if (scenario === "window changed") context = "other document";
        return { ok: false, code: "partial_delivery", effect: "unverifiable" };
      }
      return { effect: "confirmed" };
    });
    const { native, close } = nativeDriverFixture(tool, async () => ({
      instance: "fixture-instance",
      context,
      label: "fixture.exe",
      reusable: true,
      geometry: "fixture-geometry",
    }));
    const call = async (input: Args) => {
      const args = { ...target, ...input };
      const stop = signal();
      const approved = await native.approvalBinding(args, stop);
      const observation = await native.call(args, stop, approved, vi.fn());
      return { image: observation.image, result: JSON.parse(observation.text) };
    };
    const input = { ...coordinateDrag, duration_ms: 450 };
    try {
      await call({ action: "capture", mode: "vision" });
      const observed = await call({
        ...input,
        delivery_mode: "foreground",
        mode: "vision",
        ...(scenario !== "without capture_after" && { capture_after: true }),
      });
      expect(observed.result).toMatchObject({
        action,
        ok: false,
        verdict: { status: "unverified" },
        do_not_replay: true,
      });
      expect(observed.result.code).toBe("partial_delivery");
      if (scenario === "readback") expect(observed.image).toMatch(/^data:image\/png;base64,/);
      else expect(observed.image).toBeUndefined();
      if (scenario === "window changed")
        expect(observed.result).toMatchObject({
          followup_capture_error: { code: "window_identity_mismatch" },
        });
      expect(
        tool.mock.calls.filter(([name]) => !["start_session", "list_windows"].includes(name)),
      ).toEqual([
        ["get_window_state", expect.objectContaining(target)],
        [
          "drag",
          expect.objectContaining({
            ...target,
            delivery_mode: "foreground",
            duration_ms: 450,
          }),
        ],
        ...(scenario === "readback"
          ? [["get_window_state", expect.objectContaining({ ...target, include_screenshot: true })]]
          : []),
      ]);
    } finally {
      close();
    }
  },
);

test("a new capture reports the addresses it published and stale input requests fresh observation", async () => {
  let imageAvailable = true;
  const fixture = nativeCompositeFixture((tool) =>
    tool === "get_window_state"
      ? {
          ...target,
          ...(imageAvailable && { screenshot_base64: fixturePng }),
          elements: [axControl("Continue", 1)],
        }
      : undefined,
  );
  try {
    await expect(fixture.run({ action: "capture", mode: "som" })).resolves.toMatchObject({
      addressing: { element: true, coordinate: true },
      replaces_previous_observation: true,
    });
    await expect(fixture.run({ action: "capture", mode: "vision" })).resolves.toMatchObject({
      addressing: { element: false, coordinate: true },
      replaces_previous_observation: true,
    });
    const recovery = { action: "capture", mode: "som", ...target };
    for (const mode of [undefined, "vision"] as const) {
      await expect(
        fixture.run({ action: "click", element: 1, ...(mode && { mode }) }),
      ).resolves.toMatchObject({
        code: "stale_element",
        dispatched: false,
        committed: "not_committed",
        recovery,
      });
    }
    imageAvailable = false;
    await expect(fixture.run({ action: "capture", mode: "som" })).resolves.toMatchObject({
      addressing: { element: true, coordinate: false },
      screenshot_unavailable: true,
    });
    await expect(
      fixture.run({ action: "click", coordinate: [2, 3], mode: "ax", delivery_mode: "background" }),
    ).resolves.toMatchObject({
      code: "stale_frame",
      dispatched: false,
      recovery: { ...recovery, delivery_mode: "background" },
    });
    expect(fixture.tool).not.toHaveBeenCalledWith("click", expect.anything());
  } finally {
    fixture.close();
  }
});

test.each(["preflight", "input plan"])(
  "stale AX element recovery preserves the explicit capture mode in %s",
  async (stage) => {
    const fixture = nativeCompositeFixture((tool) =>
      tool === "get_window_state" ? { ...target, elements: [axControl("Continue", 1)] } : undefined,
    );
    try {
      await expect(fixture.run({ action: "capture", mode: "ax" })).resolves.toMatchObject({
        addressing: { element: true, coordinate: false },
      });
      const options = { ...target, mode: "ax", delivery_mode: "background" };
      const click = { action: "click", element: 1 };
      const markDispatched = vi.fn();
      const before = fixture.tool.mock.calls.length;
      let refusal;
      if (stage === "preflight") {
        const input = { ...click, ...options, element: 2 };
        expect(() => validateNativeArguments(input, "initial")).not.toThrow();
        refusal = JSON.parse(fixture.native.preflight(input)!.text);
        expect(fixture.tool).toHaveBeenCalledTimes(before);
      } else {
        const sequence = { action: "sequence", ...options, steps: [click] };
        expect(() => validateNativeArguments(sequence, "initial")).not.toThrow();
        expect(fixture.native.preflight(sequence)).toBeUndefined();
        const plan = vi.spyOn(nativeInput, "planInput");
        const guard = vi.fn(() => {
          if (guard.mock.calls.length === 1) {
            // Inject a planner refusal after the validated sequence passes preflight.
            plan.mockReturnValueOnce(
              nativeInput.invalid("Stale fixture element.", "stale_element"),
            );
          }
        });
        try {
          const receipt = await fixture.run(sequence, signal(), guard, markDispatched);
          expect(receipt).toMatchObject({ ok: false, completed: 0 });
          expect(markDispatched).not.toHaveBeenCalled();
          expect(fixture.tool).toHaveBeenCalledTimes(before);
          refusal = receipt.steps[0];
        } finally {
          plan.mockRestore();
        }
      }
      expect(refusal).toMatchObject({
        code: "stale_element",
        dispatched: false,
        committed: "not_committed",
        recovery: { action: "capture", ...options },
      });
      expect(() => validateNativeArguments(refusal.recovery, "initial")).not.toThrow();
    } finally {
      fixture.close();
    }
  },
);

test("executable discovery includes an off-screen exact window, never a similarly named process", async () => {
  const match = { ...target, app_name: "editor.exe", title: "Draft", is_on_screen: false };
  const tool = vi.fn((name: string, args: Args) =>
    name === "list_windows" && args.on_screen_only === false
      ? { windows: [match, { ...match, app_name: "myeditor.exe", pid: 208 }] }
      : { windows: [] },
  );
  const { call, close } = nativeDriverFixture(tool);
  try {
    expect((await call({ action: "list_windows", app: "editor.exe" })).result).toMatchObject({
      windows: [{ ...match, visibility: "off_screen" }],
      count: 1,
      guidance: expect.stringContaining("focus_app"),
      recovery: {
        action: "focus_app",
        app: match.app_name,
        ...target,
        raise_window: true,
        requires_foreground_permission: true,
        verify_after: { action: "list_windows", app: match.app_name, ...target },
      },
    });
    expect((await call({ action: "list_windows" })).result).toEqual({ windows: [], count: 0 });
    expect(
      (await call({ action: "list_windows", app: "editor.exe", delivery_mode: "background" }))
        .result,
    ).toEqual({
      windows: [{ ...match, visibility: "off_screen" }],
      count: 1,
    });
    expect(tool.mock.calls.map(([name]) => name)).toEqual([
      "start_session",
      "list_windows",
      "list_windows",
      "list_windows",
    ]);
    expect(tool).toHaveBeenCalledWith(
      "list_windows",
      expect.objectContaining({ on_screen_only: true }),
    );
  } finally {
    close();
  }
});

test("off-screen recovery needs a separate approved focus call and fresh visibility readback", async () => {
  let visible = false;
  const match = { ...target, app_name: "editor.exe", title: "Draft" };
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "list_windows") return { windows: [{ ...match, is_on_screen: visible }] };
    if (tool === "bring_to_front") {
      visible = true;
      return { effect: "confirmed" };
    }
  });
  try {
    const discovered = await fixture.run({ action: "list_windows", app: match.app_name });
    expect(discovered.windows[0].visibility).toBe("off_screen");
    const { requires_foreground_permission, verify_after, ...focus } = discovered.recovery;
    expect(requires_foreground_permission).toBe(true);
    expect(nativeCapabilities(focus)).toContain("focus");
    expect(fixture.tool).not.toHaveBeenCalledWith("bring_to_front", expect.anything());
    await expect(fixture.run(focus)).resolves.toMatchObject({ ok: true });
    expect(fixture.tool).toHaveBeenCalledWith("bring_to_front", expect.objectContaining(target));
    await expect(fixture.run(verify_after)).resolves.toMatchObject({
      windows: [{ ...match, is_on_screen: true }],
    });
    expect(fixture.tool).not.toHaveBeenCalledWith("click", expect.anything());
  } finally {
    fixture.close();
  }
});

test("native capture keeps AX and vision separate and reports missing modalities without another read", async () => {
  let driverState: Args = {};
  const fixture = nativeCompositeFixture((name) =>
    name === "get_window_state" ? { ...target, ...driverState } : undefined,
  );
  const capture = async (mode: "ax" | "vision" | "som") => {
    const input = { ...target, action: "capture", mode };
    const stop = signal();
    const approval = await fixture.native.approvalBinding(input, stop);
    return fixture.native.call(input, stop, approval);
  };
  try {
    driverState = { screenshot_base64: fixturePng };
    const ax = await capture("ax");
    expect(ax.image).toBeUndefined();
    expect(JSON.parse(ax.text)).toMatchObject({ ok: false, code: "no_accessibility_tree" });
    const som = await capture("som");
    expect(som.image).toMatch(/^data:image\/png;base64,/);
    expect(JSON.parse(som.text)).toMatchObject({
      ax_unavailable: true,
      addressing: { element: false },
    });

    driverState = {
      elements: [axControl("Private AX label", 1)],
      observations: [{ role: "text", label: "Private AX note" }],
    };
    const vision = await capture("vision");
    expect(vision.image).toBeUndefined();
    expect(JSON.parse(vision.text)).toMatchObject({ ok: false, code: "capture_failed" });
    driverState.screenshot_base64 = fixturePng;
    const image = await capture("vision");
    expect(image.image).toMatch(/^data:image\/png;base64,/);
    expect(image.text).not.toContain("Private AX");
    expect(fixture.tool.mock.calls.filter(([name]) => name === "get_window_state")).toEqual(
      [
        [false, true],
        [true, true],
        [true, false],
        [true, false],
      ].map(([include_screenshot, include_accessibility_tree]) => [
        "get_window_state",
        expect.objectContaining({ ...target, include_screenshot, include_accessibility_tree }),
      ]),
    );
    expect(fixture.tool).not.toHaveBeenCalledWith("bring_to_front", expect.anything());
    expect(fixture.tool).not.toHaveBeenCalledWith("get_desktop_state", expect.anything());
  } finally {
    fixture.close();
  }
});

test("AX distinguishes an entirely malformed element list from a valid empty tree or usable observations", async () => {
  const malformed = [{ ...axControl("Invalid", 1), element_token: "bad token" }];
  let state: Args = { elements: malformed, observations: [] };
  const fixture = nativeCompositeFixture((name) =>
    name === "get_window_state" ? { ...target, ...state } : undefined,
  );
  const capture = () => fixture.run({ action: "capture", mode: "ax" });
  try {
    await expect(capture()).resolves.toMatchObject({ ok: false, code: "no_accessibility_tree" });

    state = { elements: [] };
    await expect(capture()).resolves.toMatchObject({
      mode: "ax",
      elements: [],
      addressing: { element: false },
    });

    state = { elements: [...malformed, axControl("Valid", 1)] };
    await expect(capture()).resolves.toMatchObject({
      mode: "ax",
      elements: [{ label: "Valid" }],
      addressing: { element: true },
    });

    const observations = [{ role: "text", label: "Valid observation" }];
    state = { elements: malformed, observations };
    await expect(capture()).resolves.toMatchObject({
      mode: "ax",
      elements: [],
      observations,
      addressing: { element: false },
    });
  } finally {
    fixture.close();
  }
});

test("off-screen capture keeps usable AX and preserves independent input receipts when readback fails", async () => {
  let visible = false;
  let captureFails = false;
  const match = { ...target, app_name: "editor.exe", title: "Draft" };
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "list_windows") return { windows: [{ ...match, is_on_screen: visible }] };
    if (tool === "get_window_state")
      return captureFails
        ? { status: "failed", code: "capture_failed" }
        : { ...target, screenshot_base64: fixturePng, elements: [axControl("Continue", 1)] };
    if (tool === "click") {
      visible = false;
      captureFails = true;
      return { effect: "confirmed" };
    }
  });
  try {
    const capture = { action: "capture", app: match.app_name, mode: "som" };
    await expect(fixture.run(capture)).resolves.toMatchObject({
      visibility: "off_screen",
      addressing: { element: true, coordinate: false },
      recovery: { action: "focus_app", app: match.app_name, ...target },
    });
    expect(fixture.tool).toHaveBeenCalledWith(
      "get_window_state",
      expect.objectContaining({
        include_screenshot: false,
        include_accessibility_tree: true,
      }),
    );
    await expect(fixture.run({ ...capture, mode: "ax" })).resolves.not.toHaveProperty("recovery");
    fixture.tool.mockClear();
    await expect(fixture.run({ ...capture, mode: "vision" })).resolves.toMatchObject({
      ok: false,
      code: "capture_failed",
      visibility: "off_screen",
    });
    expect(fixture.tool).not.toHaveBeenCalledWith("get_window_state", expect.anything());
    expect(fixture.tool).not.toHaveBeenCalledWith("bring_to_front", expect.anything());
    await expect(
      fixture.run({ ...capture, delivery_mode: "background" }),
    ).resolves.not.toHaveProperty("recovery");
    captureFails = true;
    await expect(fixture.run(capture)).resolves.toMatchObject({
      ok: false,
      code: "capture_failed",
      visibility: "off_screen",
      recovery: { action: "focus_app", app: match.app_name, ...target },
    });
    visible = true;
    captureFails = false;
    await fixture.run(capture);
    const receipt = await fixture.run({
      action: "click",
      element: 1,
      capture_after: true,
      delivery_mode: "background",
    });
    expect(receipt).toMatchObject({
      ok: true,
      action: "click",
      verdict: { status: "confirmed" },
      followup_capture_error: { code: "capture_failed" },
      followup_capture: { visibility: "off_screen" },
    });
    expect(receipt.followup_capture).not.toHaveProperty("recovery");
    expect(fixture.tool.mock.calls.filter(([name]) => name === "click")).toHaveLength(1);
  } finally {
    fixture.close();
  }
});

test.each(["window_identity_mismatch", "window_not_found"])(
  "an off-screen capture loses its focus recovery when evidence reports %s",
  async (code) => {
    let changed = false;
    const match = { ...target, app_name: "editor.exe", title: "Draft", is_on_screen: false };
    const fixture = nativeCompositeFixture((tool) => {
      if (tool === "list_windows") return { windows: [match] };
      if (tool === "get_window_state")
        return changed
          ? code === "window_identity_mismatch"
            ? { ...target, window_id: 66 }
            : { status: "failed", code }
          : { ...target, elements: [axControl("Continue", 1)] };
      if (tool === "click") {
        changed = true;
        return { effect: "confirmed" };
      }
    });
    try {
      const capture = { action: "capture", app: match.app_name, mode: "ax" };
      await fixture.run(capture);
      const click = await fixture.run({
        action: "click",
        element: 1,
        capture_after: true,
        mode: "ax",
      });
      expect(click).toMatchObject({
        ok: true,
        action: "click",
        followup_capture_error: { code },
        followup_capture: { guidance: expect.stringContaining("list_windows") },
      });
      expect(click.followup_capture).not.toHaveProperty("recovery");
      const observation = await fixture.run(capture);
      expect(observation).toMatchObject({
        ok: false,
        code,
        guidance: expect.stringContaining("list_windows"),
      });
      expect(observation).not.toHaveProperty("recovery");
    } finally {
      fixture.close();
    }
  },
);

test("background click delivery_unknown keeps fresh AX evidence without confirming, focusing, or replaying", async () => {
  let acted = false;
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") {
      acted = true;
      return { status: "failed", code: "delivery_unknown", committed: "unknown" };
    }
    if (tool === "get_window_state") {
      return { ...target, elements: [axControl(acted ? "Queued" : "Queue", acted ? 2 : 1)] };
    }
  });
  try {
    await fixture.run({ action: "capture", mode: "ax", delivery_mode: "background" });
    const markDispatched = vi.fn();
    const receipt = await fixture.run(
      { action: "click", element: 1, mode: "ax", capture_after: true, delivery_mode: "background" },
      signal(),
      vi.fn(),
      markDispatched,
    );
    expect(receipt).toMatchObject({
      ok: false,
      code: "delivery_unknown",
      committed: "unknown",
      verdict: { status: "unverified", recommended: "inspect_readback" },
      do_not_replay: true,
      elements: [expect.objectContaining({ label: "Queued" })],
    });
    expect(receipt.verified).not.toBe(true);
    expect(markDispatched).toHaveBeenCalledTimes(1);
    expect(
      fixture.tool.mock.calls.filter(
        ([tool]) => tool !== "start_session" && tool !== "list_windows",
      ),
    ).toEqual([
      ["get_window_state", expect.objectContaining({ ...target, include_screenshot: false })],
      ["click", expect.objectContaining({ ...target, delivery_mode: "background" })],
      ["get_window_state", expect.objectContaining({ ...target, include_screenshot: false })],
    ]);
  } finally {
    fixture.close();
  }
});

test("native input AX readback projects only known states and compares the fresh indexes", async () => {
  let acted = false;
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") {
      acted = true;
      return { effect: "unverifiable" };
    }
    if (tool !== "get_window_state") return;
    return {
      ...target,
      elements_complete: true,
      elements: [
        {
          ...axControl("Search", 2),
          element_index: acted ? 7 : 1,
          enabled: acted,
          selected: acted,
          is_password: false,
          value: acted ? "Result" : "old-private-search-value",
          actions: ["set_value", "provider-private-action"],
        },
        {
          ...axControl("Password", 2),
          element_index: acted ? 8 : 2,
          is_password: true,
          value: acted ? "private-after" : "private-before",
          enabled: "unknown",
        },
      ],
    };
  });
  try {
    const initial = await fixture.run({ action: "capture", mode: "ax" });
    expect(initial.elements[0]).toMatchObject({
      enabled: false,
      selected: false,
      supports_set_value: true,
    });
    expect(initial.elements[0]).not.toHaveProperty("focused");
    expect(initial.elements[1]).not.toHaveProperty("enabled");
    const receipt = await fixture.run({
      action: "click",
      element: 1,
      mode: "ax",
      capture_after: true,
    });
    expect(receipt).toMatchObject({
      verdict: {
        status: "unverified",
        recommended: "inspect_readback",
        guidance: expect.stringContaining("capture again only if it is insufficient"),
      },
      do_not_replay: true,
      changes: [
        { index: 7, field: "enabled", before: false, after: true },
        { index: 7, field: "selected", before: false, after: true },
        { index: 7, field: "value_changed" },
      ],
    });
    expect(receipt.changes).toHaveLength(3);
    expect(receipt.elements[1]).not.toHaveProperty("value");
    for (const privateValue of [
      "old-private-search-value",
      "private-before",
      "private-after",
      "provider-private-action",
    ])
      expect(JSON.stringify(receipt)).not.toContain(privateValue);
    expect(
      fixture.tool.mock.calls
        .filter(([tool]) => ["get_window_state", "click"].includes(tool))
        .map(([tool]) => tool),
    ).toEqual(["get_window_state", "click", "get_window_state"]);
  } finally {
    fixture.close();
  }
});

test.each(["empty", "failed", "route_mismatch"] as const)(
  "an unverified input preserves recovery guidance for %s",
  async (readback) => {
    let acted = false;
    const fixture = nativeCompositeFixture((tool) => {
      if (tool === "click") {
        acted = true;
        return readback === "route_mismatch"
          ? { effect: "confirmed", delivery_mode: "foreground" }
          : { effect: "unverifiable" };
      }
      if (tool === "get_window_state")
        return !acted
          ? { ...target, elements: [axControl("Continue", 1)] }
          : readback === "failed"
            ? { status: "failed", code: "capture_failed" }
            : { ...target, elements: readback === "empty" ? [] : [axControl("Continue", 1)] };
    });
    try {
      await fixture.run({ action: "capture", mode: "ax" });
      const result = await fixture.run({
        action: "click",
        element: 1,
        mode: "ax",
        capture_after: true,
        delivery_mode: "background",
      });
      expect(result).toMatchObject({
        action: "click",
        do_not_replay: true,
        verdict: { status: "unverified", recommended: "capture" },
        ...(readback === "failed"
          ? { followup_capture_error: { code: "capture_failed" } }
          : readback === "empty"
            ? { elements: [] }
            : {
                code: "background_route_unverified",
                elements: [expect.objectContaining({ label: "Continue" })],
                verdict: {
                  status: "unverified",
                  recommended: "capture",
                  guidance: expect.stringContaining("Do not retry or escalate this action"),
                },
              }),
      });
    } finally {
      fixture.close();
    }
  },
);

test.each([
  "element",
  "coordinate",
  "cancel",
  "fast",
  "no_change",
  "target_disappears",
  "no_elements",
  "partial_dispatch",
  "route_conflict",
  "refused",
  "overlap",
  "duplicate",
  "incomplete",
  "already_selected",
  "without_ax_readback",
] as const)("selection readback waits only on a clear pending selection (%s)", async (scenario) => {
  const stop = new AbortController();
  let acted = false;
  let changed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const box = { x: 2, y: 2, width: 8, height: 8 };
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") {
      acted = true;
      timer = setTimeout(
        () => {
          if (scenario === "cancel") stop.abort();
          else if (scenario !== "no_change") changed = true;
        },
        scenario === "fast" ? 15 : 140,
      );
      if (scenario === "partial_dispatch") return { effect: "unverifiable", partial: true };
      if (scenario === "route_conflict") return { effect: "unverifiable", path: "global_input" };
      if (scenario === "refused") return { status: "refused", effect: "refused" };
      return { effect: "confirmed" };
    }
    if (tool === "get_window_state")
      return {
        ...target,
        capture_id: "selection-frame",
        screenshot_base64: fixturePng,
        elements_complete: scenario !== "incomplete",
        ...(scenario === "no_elements" && acted
          ? {}
          : {
              elements:
                scenario === "target_disappears" && acted
                  ? []
                  : [
                      {
                        ...axControl("Songs", acted ? 2 : 1),
                        selected: changed || scenario === "already_selected",
                        screenshot_frame: box,
                      },
                      ...(scenario === "overlap" || scenario === "duplicate"
                        ? [
                            {
                              ...axControl(scenario === "overlap" ? "Albums" : "Songs", 1),
                              element_index: 2,
                              element_token: "frame-1:2",
                              selected: true,
                              screenshot_frame: scenario === "overlap" ? box : { ...box, x: 12 },
                            },
                          ]
                        : []),
                    ],
            }),
      };
  });
  try {
    const byElement = scenario === "element";
    await fixture.run({ action: "capture", mode: byElement ? "ax" : "som" });
    const result = fixture.run(
      {
        action: "click",
        ...(byElement ? { element: 1 } : { coordinate: [5, 5] }),
        capture_after: true,
        mode: scenario === "without_ax_readback" ? "som" : "ax",
        delivery_mode: "background",
      },
      stop.signal,
    );
    if (scenario === "cancel")
      await expect(result).rejects.toMatchObject({ code: "computer_stopped" });
    else {
      const receipt = await result;
      const changes = byElement || scenario === "coordinate" || scenario === "fast";
      if (scenario === "no_elements") {
        expect(receipt).toMatchObject({
          ok: true,
          verdict: { status: "confirmed" },
          followup_capture_error: { code: "no_accessibility_tree" },
        });
        expect(receipt).not.toHaveProperty("addressing");
      } else if (scenario === "target_disappears") {
        expect(receipt.elements).toEqual([]);
        expect(receipt.addressing.element).toBe(false);
      } else expect(receipt.elements[0].selected).toBe(changes || scenario === "already_selected");
      if (changes)
        expect(receipt.changes).toEqual([
          { index: 1, field: "selected", before: false, after: true },
        ]);
    }
    if (!byElement)
      expect(fixture.tool).toHaveBeenCalledWith(
        "click",
        expect.objectContaining({ x: 5, y: 5, capture_id: "selection-frame" }),
      );
    expect(
      fixture.tool.mock.calls
        .filter(([tool]) => ["get_window_state", "click"].includes(tool))
        .map(([tool]) => tool),
    ).toEqual([
      "get_window_state",
      "click",
      "get_window_state",
      ...(["element", "coordinate", "no_change"].includes(scenario) ? ["get_window_state"] : []),
    ]);
  } finally {
    clearTimeout(timer);
    fixture.close();
  }
});

test.each(["timeout", "abort_in_flight", "context_before_retry", "context_after_retry"] as const)(
  "selection retry does not bind stale addresses (%s)",
  async (scenario) => {
    let context = "selection-fixture";
    const stop = new AbortController();
    const firstLabel = "Only the initial window shows this";
    const verify = async (pid: number, hwnd: number) => ({
      instance: `${pid}:${hwnd}`,
      context,
      label: "fixture.exe",
      reusable: true,
    });
    let clicks = 0;
    let reads = 0;
    const fixture = nativeDriverFixture(
      () => ({}),
      verify,
      (tool, args) => {
        let state: Args = { effect: "confirmed" };
        if (tool === "click") clicks++;
        if (tool === "list_windows") state = { windows: [localWindow] };
        if (tool === "get_window_state") {
          expect(args).not.toHaveProperty("since");
          reads++;
          if (reads === 2 && scenario === "context_before_retry") context = "changed";
          if (reads === 3) {
            if (scenario === "timeout") return;
            if (scenario === "abort_in_flight") {
              queueMicrotask(() => stop.abort());
              return;
            }
            if (scenario === "context_after_retry") context = "changed";
          }
          state = {
            ...target,
            elements: [{ ...axControl(firstLabel, reads), selected: reads === 3 }],
          };
        }
        return { result: { structuredContent: state } };
      },
    );
    const run = async (input: Args) => {
      const args = fixture.native.prepare({ ...target, ...input });
      const approved = await fixture.native.approvalBinding(args, stop.signal);
      return JSON.parse((await fixture.native.call(args, stop.signal, approved)).text);
    };
    try {
      await run({ action: "capture", mode: "ax" });
      const result = run({ action: "click", element: 1, mode: "ax", capture_after: true });
      if (scenario === "abort_in_flight") {
        await expect(result).rejects.toMatchObject({ code: "computer_stopped" });
      } else {
        const receipt = await result;
        expect(receipt).toMatchObject({ action: "click", verdict: { status: "confirmed" } });
        expect(receipt).not.toHaveProperty("elements");
        expect(receipt).not.toHaveProperty("selected_controls");
        expect(receipt).not.toHaveProperty("changes");
        if (scenario === "timeout") {
          expect(receipt).toMatchObject({
            addressing: { element: false, coordinate: false },
            followup_capture: {
              code: "selection_readback_timeout",
              first_observation: { label: firstLabel, selected: false },
            },
          });
          expect(receipt.followup_capture.first_observation).not.toHaveProperty("index");
        } else {
          expect(receipt).toMatchObject({
            followup_capture_error: { code: "window_identity_mismatch" },
          });
          expect(JSON.stringify(receipt)).not.toContain(firstLabel);
        }
      }
      expect({ reads, clicks }).toEqual({
        reads: scenario === "context_before_retry" ? 2 : 3,
        clicks: 1,
      });
    } finally {
      fixture.close();
    }
  },
);

test("a slow first AX read can be supplemented without replaying an unverified click", async () => {
  let selected = false;
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  let clicks = 0;
  const samples: boolean[] = [];
  const fixture = nativeDriverFixture(
    () => ({}),
    async (pid, hwnd) => ({
      instance: `${pid}:${hwnd}`,
      context: "same",
      label: "fixture.exe",
      reusable: true,
    }),
    (tool, args) => {
      let state: Args = { effect: "confirmed" };
      if (tool === "list_windows") state = { windows: [localWindow] };
      if (tool === "click") {
        clicks++;
        selectionTimer = setTimeout(() => {
          selected = true;
        }, 265);
        state = { effect: "unverifiable" };
      }
      if (tool === "get_window_state") {
        expect(args).not.toHaveProperty("since");
        samples.push(selected);
        state = {
          ...target,
          elements_complete: true,
          elements: [{ ...axControl("Delayed", samples.length), selected }],
        };
        if (clicks)
          return new Promise((done) =>
            setTimeout(() => done({ result: { structuredContent: state } }), 390),
          );
      }
      return { result: { structuredContent: state } };
    },
  );
  const run = async (input: Args) => {
    const args = fixture.native.prepare({ ...target, ...input });
    const stop = signal();
    const approved = await fixture.native.approvalBinding(args, stop);
    return JSON.parse((await fixture.native.call(args, stop, approved)).text);
  };
  try {
    await run({ action: "capture", mode: "ax" });
    const receipt = await run({ action: "click", element: 1, mode: "ax", capture_after: true });
    expect(receipt).toMatchObject({
      verdict: { status: "unverified", recommended: "inspect_readback" },
      do_not_replay: true,
      changes: [{ index: 1, field: "selected", before: false, after: true }],
      selected_controls: [{ index: 1, label: "Delayed", selected: true }],
    });
    expect({ samples, clicks }).toEqual({ samples: [false, false, true], clicks: 1 });
  } finally {
    clearTimeout(selectionTimer);
    fixture.close();
  }
});

test("compact AX readback keeps current addresses and a standalone capture returns full rows", async () => {
  const large = axRows(35).map((control) => ({ ...control, enabled: true }));
  let revision = 1;
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") {
      revision++;
      return { effect: "confirmed" };
    }
    if (tool === "get_window_state") {
      const elements = large.map((control) => ({
        ...control,
        element_token: `frame-${revision}:${control.element_index}`,
        ...(control.element_index === 2 && { selected: revision > 1 }),
      }));
      if (revision > 1) {
        elements[2] = { ...elements[2]!, element_index: 42 };
        [elements[3], elements[4]] = [elements[4]!, elements[3]!];
      }
      return { ...target, elements_complete: true, ui_tree_revision: revision, elements };
    }
  });
  try {
    const initial = await fixture.run({ action: "capture", mode: "ax" });
    expect(initial).not.toHaveProperty("element_format");
    const readback = await fixture.run({
      action: "click",
      element: 1,
      mode: "ax",
      capture_after: true,
    });
    expect(readback).toMatchObject({
      element_format: { compact_row: ["index", "role", "label"] },
      addressing: { element: true, coordinate: false },
      changes: [{ index: 2, field: "selected", before: false, after: true }],
      selected_controls: [{ index: 2, label: "Control 2", selected: true }],
    });
    expect(readback.elements).toHaveLength(35);
    expect(readback.elements[0]).toEqual([1, "button", "Control 1"]);
    expect(readback.elements[1]).toMatchObject({ index: 2, selected: true });
    expect(readback.elements[2]).toMatchObject({ index: 42, enabled: true });
    expect(readback.elements[3]).toMatchObject({ index: 5, enabled: true });
    await expect(fixture.run({ action: "click", element: 3 })).resolves.toMatchObject({
      code: "stale_element",
    });
    await fixture.run({ action: "click", element: 1 });
    expect(fixture.tool).toHaveBeenLastCalledWith(
      "click",
      expect.objectContaining({ element_token: "frame-2:1", ui_tree_revision: 2 }),
    );
    const full = await fixture.run({ action: "capture", mode: "ax" });
    expect(full).not.toHaveProperty("element_format");
    expect(full.elements[0]).toMatchObject({ index: 1, enabled: true });
    expect(Buffer.byteLength(JSON.stringify(readback.elements))).toBeLessThan(
      Buffer.byteLength(JSON.stringify(full.elements)),
    );
  } finally {
    fixture.close();
  }
});

const selectionStep = (label: string) => ({
  action: "click",
  selector: { role: "button", label },
  expect_selected: true,
});

test("selection sequences require exact background clicks, read permission, and no replayable plan", () => {
  const select = selectionStep("Songs");
  const sequence = { action: "sequence", delivery_mode: "background", steps: [select] };
  validateNativeArguments(sequence);
  expect(nativeCapabilities(sequence)).toContain("read");
  for (const invalid of [
    select,
    { ...sequence, delivery_mode: "foreground" },
    { ...sequence, plan_id: "selection" },
    { ...sequence, steps: [{ ...select, selector: { label: "Songs" } }] },
    { ...sequence, steps: [{ ...select, selector: { role: " ", label: "Songs" } }] },
    { ...sequence, steps: [{ ...select, modifiers: ["ctrl"] }] },
    { ...sequence, steps: [{ ...select, button: "right" }] },
    { ...sequence, steps: [{ ...select, expect_selected: false }] },
    { ...sequence, steps: [select, { action: "key", keys: "tab" }] },
    { ...sequence, steps: [select, { action: "click", selector: { label: "Next" } }] },
  ])
    expect(() => validateNativeArguments(invalid)).toThrow();
});

test("a sequence verifies unconfirmed selections and reuses only fresh in-sequence addresses", async () => {
  let reads = 0;
  let a = false;
  let b = false;
  const fixture = nativeCompositeFixture((name, args) => {
    if (name === "get_window_state") {
      reads++;
      const row = (label: string, index: number, selected: boolean) => ({
        ...axControl(label, reads),
        element_index: index,
        element_token: `frame-${reads}:${index}`,
        selected,
      });
      return {
        ...target,
        elements_complete: true,
        ui_tree_revision: reads,
        elements: [
          // The first capture leaves a stale selected state. Sequence must read anew.
          row("A", 1, reads === 1 || a),
          row("B", a ? 9 : 2, b),
          row("Already", 3, true),
        ],
      };
    }
    if (name === "click") {
      if (args.element_token === "frame-2:1") a = true;
      else if (args.element_token === "frame-3:9") b = true;
      else throw new Error(`stale token: ${String(args.element_token)}`);
      return b ? { effect: "confirmed" } : { effect: "unverifiable", route: "accessibility" };
    }
  });
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    const receipt = await fixture.run({
      action: "sequence",
      mode: "ax",
      capture_after: true,
      delivery_mode: "background",
      steps: [selectionStep("A"), selectionStep("B"), selectionStep("Already")],
    });
    expect(receipt).toMatchObject({
      ok: true,
      completed: 3,
      verdict: { status: "unverified" },
      do_not_replay: true,
      steps: [
        {
          ok: true,
          input_ok: true,
          effect: "unverifiable",
          verdict: { status: "unverified" },
          do_not_replay: true,
          postcondition: { status: "satisfied", selected: true },
        },
        {
          ok: true,
          verdict: { status: "confirmed" },
          postcondition: { status: "satisfied", selected: true },
        },
        { ok: true, postcondition: { status: "already_satisfied", selected: true } },
      ],
      selected_controls: expect.arrayContaining([
        { index: 9, label: "B", role: "button", selected: true },
      ]),
    });
    expect(Object.keys(receipt).indexOf("steps")).toBeLessThan(
      Object.keys(receipt).indexOf("elements"),
    );
    expect(
      fixture.tool.mock.calls
        .filter(([tool]) => ["get_window_state", "click"].includes(tool))
        .map(([tool]) => tool),
    ).toEqual([
      "get_window_state",
      "get_window_state",
      "click",
      "get_window_state",
      "click",
      "get_window_state",
    ]);
  } finally {
    fixture.close();
  }
});

test.each([
  "unchanged",
  "ambiguous",
  "unknown",
  "incomplete",
  "unknown_commit",
  "refused",
  "partial",
  "route_mismatch",
] as const)(
  "a selection sequence stops with its prefix when the next postcondition is unproved (%s)",
  async (scenario) => {
    const fixture = nativeCompositeFixture((name) => {
      if (name === "click") {
        if (scenario === "unknown_commit") return { effect: "unverifiable", committed: "unknown" };
        if (scenario === "refused") return { status: "refused", effect: "refused" };
        if (scenario === "partial") return { effect: "unverifiable", partial: true };
        if (scenario === "route_mismatch") return { effect: "unverifiable", path: "global_input" };
        return { effect: "confirmed" };
      }
      if (name === "get_window_state")
        return {
          ...target,
          elements_complete: scenario !== "incomplete",
          elements: [
            { ...axControl("Ready", 1), selected: true },
            {
              ...axControl("Waiting", 1),
              element_index: 2,
              element_token: "frame-1:2",
              ...(scenario !== "unknown" && { selected: false }),
            },
            ...(scenario === "ambiguous"
              ? [
                  {
                    ...axControl("Waiting", 1),
                    element_index: 3,
                    element_token: "frame-1:3",
                    selected: false,
                  },
                ]
              : []),
          ],
        };
    });
    try {
      await fixture.run({ action: "capture", mode: "ax" });
      const receipt = await fixture.run({
        action: "sequence",
        delivery_mode: "background",
        steps: [selectionStep("Ready"), selectionStep("Waiting"), selectionStep("Never")],
      });
      const incomplete = scenario === "incomplete";
      const localRefusal = incomplete || scenario === "unknown" || scenario === "ambiguous";
      expect(receipt).toMatchObject({ ok: false, completed: incomplete ? 0 : 1 });
      expect(receipt.steps).toHaveLength(incomplete ? 1 : 2);
      expect(receipt.steps.at(-1)).toMatchObject({
        ok: false,
        postcondition: { status: scenario === "unchanged" ? "unsatisfied" : "unknown" },
      });
      expect(fixture.tool.mock.calls.filter(([tool]) => tool === "click")).toHaveLength(
        localRefusal ? 0 : 1,
      );
      expect(fixture.tool.mock.calls.filter(([tool]) => tool === "get_window_state")).toHaveLength(
        scenario === "unchanged" ? 4 : 2,
      );
    } finally {
      fixture.close();
    }
  },
);

test.each([
  "prefix",
  "outer_unknown_commit",
  "hidden_error",
  "conflicting_evidence",
  "unknown_route",
  "no_public_capture",
] as const)(
  "selection sequences keep AX bindings and raw receipt evidence private (%s)",
  async (scenario) => {
    const label = "X".repeat(240);
    let reads = 0;
    let clicks = 0;
    const fixture = nativeDriverFixture(
      () => ({}),
      async (pid, hwnd) => ({
        instance: `${pid}:${hwnd}`,
        context: "same",
        label: "fixture.exe",
        reusable: true,
      }),
      (tool) => {
        let state: Args = { effect: "confirmed" };
        let outer: Args = {};
        if (tool === "list_windows") state = { windows: [localWindow] };
        if (tool === "get_window_state") {
          reads++;
          state = {
            ...target,
            elements_complete: true,
            elements: [
              {
                ...axControl(scenario === "prefix" ? `${label} suffix` : label, reads),
                selected: clicks > 0,
              },
            ],
          };
        }
        if (tool === "click") {
          clicks++;
          state = { effect: "unverifiable" };
          if (scenario === "outer_unknown_commit") outer = { committed: "unknown" };
          if (scenario === "hidden_error") state.code = "unrecognized_driver_error";
          if (scenario === "conflicting_evidence") outer = { effect: "confirmed" };
          if (scenario === "unknown_route") state.route = "accessibility_unknown";
        }
        return { result: { ...outer, structuredContent: state } };
      },
    );
    const run = async (input: Args) => {
      const args = fixture.native.prepare({ ...target, ...input });
      const stop = signal();
      const approved = await fixture.native.approvalBinding(args, stop);
      return JSON.parse((await fixture.native.call(args, stop, approved, vi.fn())).text);
    };
    try {
      await run({ action: "capture", mode: "ax" });
      const receipt = await run({ action: "sequence", steps: [selectionStep(label)] });
      expect(receipt).not.toHaveProperty("elements");
      if (scenario === "no_public_capture") {
        expect(receipt).toMatchObject({ ok: true, completed: 1, do_not_replay: true });
        await expect(run({ action: "click", element: 1 })).resolves.toMatchObject({
          code: "stale_element",
        });
        expect({ reads, clicks }).toEqual({ reads: 3, clicks: 1 });
      } else {
        expect(receipt).toMatchObject({
          ok: false,
          completed: 0,
          steps: [{ postcondition: { status: "unknown" } }],
        });
        expect({ reads, clicks }).toEqual({ reads: 2, clicks: scenario === "prefix" ? 0 : 1 });
      }
    } finally {
      fixture.close();
    }
  },
);

test.each([
  ["som", "missing"],
  ["vision", "ambiguous"],
  [undefined, "selection_unknown"],
] as const)(
  "a stopped selection sequence cannot bind an internal AX index (%s, %s)",
  async (mode, scenario) => {
    let reads = 0;
    const fixture = nativeCompositeFixture((tool) => {
      if (tool !== "get_window_state") return;
      reads++;
      return {
        ...target,
        elements_complete: true,
        elements:
          reads === 1
            ? [axControl("Public", 1)]
            : [
                {
                  ...axControl(scenario === "missing" ? "Other" : "Songs", 2),
                  element_index: 9,
                  element_token: "frame-2:9",
                },
                ...(scenario === "ambiguous"
                  ? [{ ...axControl("Songs", 2), element_index: 10, element_token: "frame-2:10" }]
                  : []),
              ],
      };
    });
    try {
      await fixture.run({ action: "capture", mode: "ax" });
      const receipt = await fixture.run({
        action: "sequence",
        capture_after: true,
        ...(mode && { mode }),
        steps: [selectionStep("Songs")],
      });
      expect(receipt).toMatchObject({
        ok: false,
        completed: 0,
        steps: [
          {
            code:
              scenario === "missing"
                ? "element_not_found"
                : scenario === "ambiguous"
                  ? "condition_ambiguous"
                  : "selection_unknown",
          },
        ],
      });
      expect(receipt).not.toHaveProperty("elements");
      await expect(fixture.run({ action: "click", element: 9 })).resolves.toMatchObject({
        code: "stale_element",
      });
      expect(fixture.tool.mock.calls.filter(([tool]) => tool === "click")).toHaveLength(0);
      expect(reads).toBe(2);
    } finally {
      fixture.close();
    }
  },
);

test.each([false, true])(
  "a sequence with explicit AX readback observes once and preserves its result (first step unverified=%s)",
  async (unverified) => {
    let acted = false;
    const fixture = nativeCompositeFixture((tool) => {
      if (tool === "click") {
        acted = true;
        return { effect: unverified ? "unverifiable" : "confirmed" };
      }
      if (tool === "get_window_state")
        return { ...target, elements: [{ ...axControl("Continue", 1), selected: acted }] };
    });
    try {
      await fixture.run({ action: "capture", mode: "ax" });
      const result = await fixture.run({
        action: "sequence",
        steps: [
          { action: "click", element: 1 },
          { action: "key", keys: "tab" },
        ],
        mode: "ax",
        capture_after: true,
        delivery_mode: "background",
      });
      expect(result).toMatchObject({
        completed: unverified ? 0 : 2,
        verdict: { status: unverified ? "unverified" : "confirmed" },
        changes: [{ index: 1, field: "selected", before: false, after: true }],
      });
      if (unverified) {
        expect(result).toHaveProperty("do_not_replay", true);
        expect(result.steps[0]).toMatchObject({
          verdict: { status: "unverified", recommended: "inspect_readback" },
          do_not_replay: true,
        });
      }
      expect(
        fixture.tool.mock.calls
          .filter(([tool]) => ["get_window_state", "click", "press_key"].includes(tool))
          .map(([tool]) => tool),
      ).toEqual([
        "get_window_state",
        "click",
        ...(!unverified ? ["press_key"] : []),
        "get_window_state",
      ]);
    } finally {
      fixture.close();
    }
  },
);

test.each([
  "duplicate",
  "driver_incomplete",
  "driver_count",
  "truncated",
  "vision",
  "missing_state",
  "no_change",
])("native feedback omits differences that cannot be compared (%s)", async (scenario) => {
  let acted = false;
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") acted = true;
    if (tool !== "get_window_state") return;
    return {
      ...target,
      screenshot_base64: fixturePng,
      ...(scenario === "driver_incomplete" && { elements_complete: false }),
      ...(scenario === "driver_count" && { total_element_count: 500 }),
      ...(scenario === "truncated" && { truncated: true }),
      elements: [
        {
          ...axControl("Continue", 1),
          ...(scenario !== "missing_state" || acted
            ? { selected: acted && scenario !== "no_change" }
            : {}),
        },
        ...(scenario === "duplicate" && acted
          ? [{ ...axControl("Continue", 1), element_index: 2, selected: true }]
          : []),
      ],
    };
  });
  try {
    await fixture.run({ action: "capture", mode: scenario === "vision" ? "vision" : "som" });
    const result = await fixture.run({
      action: "click",
      coordinate: [2, 3],
      capture_after: true,
      mode: "ax",
    });
    const expectedComparison = {
      duplicate: "no_match",
      driver_incomplete: "incomplete",
      driver_count: "incomplete",
      truncated: "incomplete",
      vision: "unsupported",
      missing_state: "no_shared_fields",
      no_change: "comparable",
    }[scenario];
    expect(result).toMatchObject({
      ok: true,
      addressing: { element: true },
      comparison: { status: expectedComparison },
    });
    expect(result.truncated).toBe(expectedComparison === "incomplete" ? true : undefined);
    expect(result).not.toHaveProperty("changes");
  } finally {
    fixture.close();
  }
});

test("AX differences are capped and omitted rather than displacing published controls", async () => {
  let acted = false;
  let crowd = false;
  const elements = axRows(499).map((row) => ({ ...row, selected: false }));
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") acted = true;
    if (tool === "get_window_state") {
      return {
        ...target,
        elements: (crowd ? elements : elements.slice(0, 12)).map((control) => ({
          ...control,
          selected: acted,
          ...(crowd && acted && { is_password: false, value: "曲".repeat(450) }),
        })),
      };
    }
  });
  try {
    const capture = { action: "capture", mode: "ax" };
    const click = { action: "click", element: 1, mode: "ax", capture_after: true };
    await fixture.run(capture);
    const capped = await fixture.run(click);
    expect(capped.elements).toHaveLength(12);
    expect(capped.changes).toHaveLength(8);
    expect(capped.comparison).toEqual({ status: "comparable", changes_truncated: true });
    expect(capped.changes.map((entry: { index: number }) => entry.index)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    acted = false;
    crowd = true;
    await expect(fixture.run(capture)).resolves.toMatchObject({ addressing: { element: true } });
    const bounded = await fixture.run(click);
    expect(bounded).toMatchObject({
      truncated: true,
      addressing: { element: true },
      comparison: { status: "incomplete", changes_truncated: true },
    });
    expect(bounded.elements.length).toBeLessThan(499);
    expect(bounded).not.toHaveProperty("changes");
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(MAX_COMPUTER_TEXT_BYTES);
  } finally {
    fixture.close();
  }
});

test.each(["changed-title", "non-reusable"])(
  "AX readback does not compare when a context cannot be matched (%s)",
  async (scenario) => {
    let title = "Original";
    let acted = false;
    const tool = vi.fn((name: string): Args => {
      if (name === "list_windows") return { windows: [{ ...localWindow, title }] };
      if (name === "get_window_state")
        return { ...target, elements: [{ ...axControl("State", 1), selected: acted }] };
      if (name === "press_key") acted = true;
      return { effect: "confirmed" };
    });
    const { native, close } = nativeDriverFixture(tool, async (pid, hwnd) => ({
      instance: `${pid}:${hwnd}`,
      context: title,
      label: localWindow.app_name,
      reusable: scenario !== "non-reusable",
    }));
    const run = async (args: Args) => {
      const stop = signal();
      const approved = await native.approvalBinding(args, stop);
      return JSON.parse((await native.call(args, stop, approved, vi.fn())).text);
    };
    try {
      await run({ ...target, action: "capture", mode: "ax" });
      if (scenario === "changed-title") title = "New context of same instance";
      const receipt = await run({
        ...target,
        action: "key",
        keys: "tab",
        mode: "ax",
        capture_after: true,
      });
      expect(receipt).toMatchObject({
        ok: true,
        comparison: { status: "unsupported" },
        elements: [{ index: 1, selected: true }],
      });
      expect(receipt).not.toHaveProperty("changes");
    } finally {
      close();
    }
  },
);

test.each(["selector", "wait", "definite-refusal"])(
  "an approved sequence reads its committed prefix once when a later step stops (%s)",
  async (failure) => {
    let acted = false;
    const fixture = nativeCompositeFixture((tool) => {
      if (tool === "scroll") acted = true;
      if (tool === "get_window_state")
        return {
          ...target,
          ...(acted && failure === "wait" && { elements_complete: false }),
          elements: [{ ...axControl("Continue", 1), selected: acted }],
        };
      if (tool === "press_key")
        return { status: "refused", dispatched: false, committed: "not_committed" };
    });
    try {
      await fixture.run({ action: "capture", mode: "ax" });
      const failingStep =
        failure === "definite-refusal"
          ? { action: "key", keys: "tab" }
          : {
              action: failure === "selector" ? "click" : "wait_until",
              selector: { label: "Unavailable" },
            };
      const sequence = {
        action: "sequence",
        steps: [
          { action: "scroll", direction: "down" },
          failingStep,
          { action: "key", keys: "enter" },
        ],
        capture_after: true,
        mode: "ax",
        delivery_mode: "background",
      };
      expect(nativeCapabilities(sequence)).toEqual(
        expect.arrayContaining(["read", "navigate", "submit"]),
      );
      expect(nativeCapabilities(sequence)).not.toContain("screenshot");
      expect(nativeCapabilities(sequence)).not.toContain("focus");
      const guard = vi.fn();
      const receipt = await fixture.run(sequence, signal(), guard);
      expect(receipt).toMatchObject({
        completed: 1,
        total: 3,
        verdict: { status: "refused" },
        do_not_replay: true,
        comparison: { status: failure === "wait" ? "incomplete" : "comparable" },
      });
      expect(receipt.steps).toHaveLength(2);
      const actionCalls = fixture.tool.mock.calls.filter(([name]) =>
        ["scroll", "get_window_state", "press_key", "click"].includes(name),
      );
      expect(actionCalls.map(([name]) => name)).toEqual([
        "get_window_state",
        "scroll",
        failure === "definite-refusal" ? "press_key" : "get_window_state",
        "get_window_state",
      ]);
      expect(actionCalls.at(-1)?.[1]).toMatchObject({ ...target, include_screenshot: false });
      expect(guard.mock.calls.length).toBeGreaterThan(1);
    } finally {
      fixture.close();
    }
  },
);

test("selection and change summaries are ahead of the large AX list and only quote published rows", async () => {
  let selected = 97;
  let crowd = false;
  const controls = axRows(499);
  const fixture = nativeCompositeFixture((tool) => {
    if (tool === "click") selected = 98;
    if (tool === "get_window_state")
      return {
        ...target,
        elements: (crowd ? controls : controls.slice(0, 100)).map((row, index) => ({
          ...row,
          ...(index >= 80 && { selected: index === selected }),
          ...(crowd && { is_password: false, value: "曲".repeat(450) }),
        })),
      };
  });
  try {
    await fixture.run({ action: "capture", mode: "ax" });
    const result = await fixture.run({
      action: "click",
      element: 98,
      mode: "ax",
      capture_after: true,
    });
    expect(result.selected_controls).toHaveLength(16);
    expect(result.selected_controls[0]).toEqual({
      index: 99,
      label: "Control 99",
      role: "button",
      selected: true,
    });
    expect(result.selected_controls_truncated).toBe(true);
    expect(result.changes).toEqual([
      { index: 98, field: "selected", before: true, after: false },
      { index: 99, field: "selected", before: false, after: true },
    ]);
    for (const key of ["comparison", "changes", "selected_controls"])
      expect(Object.keys(result).indexOf(key)).toBeLessThan(
        Object.keys(result).indexOf("elements"),
      );
    crowd = true;
    const bounded = await fixture.run({ action: "capture", mode: "ax" });
    expect(bounded.truncated).toBe(true);
    expect(bounded.elements.length).toBeLessThan(98);
    expect(bounded.selected_controls ?? []).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ index: 99 })]),
    );
    for (const control of bounded.selected_controls ?? [])
      expect(bounded.elements).toContainEqual(expect.objectContaining(control));
  } finally {
    fixture.close();
  }
});
