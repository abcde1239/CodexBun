import { beforeEach, expect, test, vi } from "vite-plus/test";
import { createDesktopToolTurn } from "@host/codex/turns/desktopToolProtocol.ts";
import { DesktopToolError, desktopToolErrorMessage } from "@host/platform/toolContract.ts";
import { createCuaBrowserSurface } from "@host/platform/windows/cua/cuaBrowserSurface.ts";
import { createDailyChromeConnections } from "@host/platform/windows/cua/cuaBrowserClient.ts";
import { classifyChromeProcesses } from "@host/platform/windows/browser/cuaChromeInstall.ts";
import { launchDailyChrome } from "@host/platform/windows/browser/cuaChromeLaunch.ts";
import type { DailyLaunchPlan } from "@host/tools/browser/userProfile/launchPlan.ts";
import { verifyNativeWindow } from "@host/platform/windows/nativeWindowIdentity.ts";
import { readChromePageIdentity } from "@host/platform/windows/browser/chromePageIdentity.ts";
import {
  createNavigationLedger,
  type NavigationLedger,
} from "@host/tools/browser/userProfile/navigationLedger.ts";
import { currentDocumentUrl, selectedPage } from "@host/tools/browser/userProfile/navigation.ts";
import { pageIdentity } from "@host/tools/browser/userProfile/windows.ts";
import { createDailyBrowser } from "@host/tools/browser/userProfile/session.ts";
import { createBrowserRouter, parseBrowserToolArguments } from "@host/tools/browser/router.ts";
import {
  parseDailyBrowserArguments,
  type DailyNavigationDelivery,
} from "@host/tools/browser/userProfile/protocol.ts";
import type { AuthorizeComputerAction } from "@host/tools/computer/windowRequest.ts";
import { createComputerTurn } from "@host/workspace/turns/computerTurn.ts";

vi.mock("@host/platform/windows/cua/cuaBrowserClient.ts", async (load) => ({
  ...(await load<typeof import("@host/platform/windows/cua/cuaBrowserClient.ts")>()),
  createDailyChromeConnections: vi.fn(),
}));
vi.mock("@host/platform/windows/browser/cuaChromeInstall.ts", () => ({
  classifyChromeProcesses: vi.fn(),
}));
vi.mock("@host/platform/windows/browser/cuaChromeLaunch.ts", async (load) => ({
  ...(await load<typeof import("@host/platform/windows/browser/cuaChromeLaunch.ts")>()),
  launchDailyChrome: vi.fn(),
}));

vi.mock("@host/platform/windows/browser/chromePageIdentity.ts", () => ({
  readChromePageIdentity: vi.fn(),
}));
vi.mock("@host/platform/windows/nativeWindowIdentity.ts", () => ({ verifyNativeWindow: vi.fn() }));
vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: async (_ms: number, value: unknown, options: { signal: AbortSignal }) => {
    options.signal.throwIfAborted();
    return value;
  },
}));

const target = { pid: 9, window_id: 99 };
const url = "https://example.test/path?q=kept#fragment";
const open = { action: "open_url", ...target, url };
const origin = "https://shared.test";
const guard = vi.fn();

function chromeWindow(pid = target.pid, window_id = target.window_id) {
  return { pid, window_id, title: "A private page title", minimized: false, is_on_screen: true };
}
function fixture(navigationLedger?: NavigationLedger, initialInstance = "original instance") {
  const signal = new AbortController().signal;
  const resolveDriver = vi.fn(async () => "fixture-driver");
  const release = vi.fn();
  const closeConnections = vi.fn();
  let windows = [chromeWindow()];
  const profiles = new Map<number, Array<Record<string, unknown>>>();
  let value = "";
  let document = "https://old.test/";
  let missingAfterClick = 0;
  let nestedDocument: string | undefined;
  let competingDocument: Record<string, unknown> | undefined;
  let explicitlyNativeDocument = false;
  let refuseBackground = false;
  let backgroundReceipt: Record<string, unknown> = {};
  let requestedDelivery: DailyNavigationDelivery | undefined;
  const waitForForegroundIdle = vi.fn(async (_signal: AbortSignal) => true);
  let moveAfterRefusal = false;
  let draftAfterRefusal: string | undefined;
  let step = 0;
  let snapshot = 0;
  let submit: "confirmed" | "unverified" | "lost_reply" | "not_committed" = "confirmed";
  let moved = false;
  let contentFlag: boolean | undefined = false;
  let privateToolbar = false;
  let truncated = false;
  let rawTruncated = false;
  let duplicated = false;
  let directWrite = false;
  let declineDraft = false;
  let readbackCount = 0;
  let nativeTabSelections: Array<boolean | undefined> = [true];
  let tabVersion = 0;
  let documentVersion = 0;
  let change: { after: string; type: "tab" | "document" } | undefined;
  let firstReadback: "missing" | "delayed" | "replaced" | "redirect" | undefined;
  let instance = initialInstance;
  vi.mocked(readChromePageIdentity).mockImplementation(async () => {
    const index = nativeTabSelections.indexOf(true);
    return index < 0
      ? undefined
      : {
          tab: `tab:${index}:${tabVersion}`,
          document: { id: `doc:${index}:${documentVersion}`, url: document },
        };
  });
  const driver = vi.fn(
    async (
      name: string,
      args: Record<string, unknown>,
      onDispatch?: () => void,
    ): Promise<Record<string, unknown>> => {
      if (name === "list_windows") return { windows };
      if (name === "get_window_state") {
        snapshot++;
        const projected = typeof args.query === "string";
        const first = projected && ++readbackCount === 1 ? firstReadback : undefined;
        if (first === "replaced") instance = "new instance with reused IDs";
        if (first === "redirect") document = "https://redirect.test/";
        const incomplete =
          truncated || (rawTruncated && !projected) || first === "delayed" || first === "replaced";
        const omitUrl = first === "missing" || (step === 1 && missingAfterClick > 0);
        if (omitUrl && missingAfterClick > 0) missingAfterClick--;
        const bar = {
          role: "Edit",
          ...(directWrite && { actions: ["set_value", "text"] }),
          depth: 1,
          label: "Address and search bar",
          value,
          enabled: true,
          is_password: false,
          element_token: `s${snapshot.toString(16).padStart(8, "0")}:3`,
          ...(contentFlag === undefined ? {} : { in_web_content: contentFlag }),
        };
        return {
          pid: args.pid,
          window_id: args.window_id,
          ui_tree_revision: snapshot,
          window_title: "A private page title - Google Chrome",
          elements_complete: !incomplete,
          truncated: incomplete,
          ...(incomplete && { truncation_reason: "node_budget" }),
          elements: [
            bar,
            ...nativeTabSelections.map((selected) => ({
              role: "TabItem",
              depth: 2,
              ...(selected !== undefined && { selected }),
              in_web_content: false,
            })),
            ...(duplicated
              ? [{ ...bar, element_token: `s${snapshot.toString(16).padStart(8, "0")}:4` }]
              : []),
            ...(privateToolbar ? [{ role: "Button", label: "Incognito" }] : []),
            {
              role: "Document",
              depth: 7,
              label: "A private page title",
              value: omitUrl ? undefined : document,
              ...(explicitlyNativeDocument && { in_web_content: false }),
            },
            ...(nestedDocument
              ? [{ role: "Document", depth: 8, label: "Embedded frame", value: nestedDocument }]
              : []),
            ...(competingDocument ? [competingDocument] : []),
            {
              role: "Document",
              depth: 6,
              label: "Omnibox Popup",
              value: "chrome://omnibox-popup.top-chrome/",
            },
            ...(profiles.get(Number(args.window_id)) ?? []),
          ].map((element, element_index) => ({ ...element, element_index })),
        };
      }
      expect(args).toMatchObject({
        ...target,
        delivery_mode:
          name === "press_key" &&
          (requestedDelivery === "foreground" || (refuseBackground && step === 3))
            ? "foreground"
            : "background",
        ui_tree_revision: snapshot,
        element_token: `s${snapshot.toString(16).padStart(8, "0")}:3`,
      });
      if (change?.after === name) {
        if (change.type === "tab") tabVersion++;
        else documentVersion++;
      }
      onDispatch?.();
      if (name === "click") expect(step++).toBe(0);
      if (name === "set_value") {
        expect(step).toBe(directWrite ? 0 : 1);
        step = 2;
        if (declineDraft) return { status: "refused" };
        value = String(args.value);
        if (moved) windows = [chromeWindow(target.pid, target.window_id + 1)];
      }
      if (name === "press_key") {
        expect([1, 2, 3]).toContain(step);
        expect(args.key).toBe("return");
        if (args.delivery_mode === "background" && refuseBackground) {
          step = 3;
          if (moveAfterRefusal) windows = [chromeWindow(target.pid, target.window_id + 1)];
          if (draftAfterRefusal !== undefined) value = draftAfterRefusal;
          return {
            effect: "refused",
            code: "background_unavailable",
            dispatched: false,
            ...backgroundReceipt,
          };
        }
        step = 0;
        if (submit === "lost_reply") throw new DesktopToolError("unavailable");
        if (submit === "not_committed") return { committed: "not_committed" };
        if (submit === "confirmed") document = value;
      }
      return { effect: "confirmed" };
    },
  );
  const borrow = vi.fn(async () => ({ call: driver, release }));
  vi.mocked(createDailyChromeConnections).mockReturnValue({ borrow, close: closeConnections });
  vi.mocked(classifyChromeProcesses).mockImplementation(
    async (pids) =>
      new Map(
        pids.map((pid) => [pid, pid === target.pid ? "daily" : pid === 8 ? "unknown" : "other"]),
      ),
  );
  vi.mocked(verifyNativeWindow).mockImplementation(async (pid, windowId) => ({
    instance: `${pid}:${windowId}:${instance}`,
    context: "A private page title",
    label: "chrome.exe",
    windowClass: "Chrome_WidgetWin_1",
    reusable: false,
  }));
  const daily = createDailyBrowser({ resolveDriver, waitForForegroundIdle, navigationLedger });
  return {
    driver,
    resolveDriver,
    borrow,
    release,
    closeConnections,
    close: () => daily.close(),
    discoveryScope: () => daily.discoveryScope(),
    dailyVisualPage: () => daily.dailyVisualPage(target),
    discover: (anchor?: typeof target) =>
      daily.call({ action: "discover", ...anchor }, signal, { guard }),
    pageInfo: (anchor = target) =>
      daily.call({ action: "page_info", ...anchor }, signal, { guard }),
    launch: (launchPlan?: DailyLaunchPlan) =>
      daily.call({ action: "launch" }, signal, { guard, launchPlan }),
    launchByIndex: (profileIndex: number) =>
      daily.call({ action: "launch", profileIndex }, signal, { guard }),
    launchProfile: () => daily.call({ action: "launch", profileSide: "right" }, signal, { guard }),
    waitForForegroundIdle,
    changeStagedAddress: () => {
      value = "https://changed.test/";
    },
    navigate: (
      anchor = target,
      address = url,
      delivery_mode?: DailyNavigationDelivery,
      markDispatched?: () => void,
    ) => {
      requestedDelivery = delivery_mode;
      return daily.call(
        { ...open, ...anchor, url: address, ...(delivery_mode && { delivery_mode }) },
        signal,
        { guard, markDispatched },
      );
    },
    setWindows: (entries: typeof windows) => {
      windows = entries;
    },
    profileControls: (windowId: number, elements: Array<Record<string, unknown>>) => {
      profiles.set(windowId, elements);
    },
    setNativeTabCount: (count: number) => {
      nativeTabSelections = Array.from({ length: count }, (_, index) => index === 0);
    },
    setNativeTabSelections: (...selection: Array<boolean | undefined>) => {
      nativeTabSelections = selection;
    },
    changePageAfter: (after: string, type: "tab" | "document") => {
      change = { after, type };
    },
    replacePage: (type: "tab" | "document") => {
      if (type === "tab") tabVersion++;
      else documentVersion++;
    },
    omitFocusedUrl: (count: number) => {
      missingAfterClick = count;
    },
    setDocument: (address: string) => {
      document = address;
    },
    setSubmission: (status: typeof submit) => {
      submit = status;
    },
    setNestedDocument: (address: string) => {
      nestedDocument = address;
    },
    blockDocumentProof: (reason: "explicitly native" | "unknown competing root") => {
      explicitlyNativeDocument = reason === "explicitly native";
      if (reason === "unknown competing root") competingDocument = { role: "Document", depth: 7 };
    },
    refuseBackground: (changed?: "window" | "draft", receipt: Record<string, unknown> = {}) => {
      refuseBackground = true;
      backgroundReceipt = receipt;
      moveAfterRefusal = changed === "window";
      draftAfterRefusal = changed === "draft" ? "https://changed.test/" : undefined;
    },
    loseWindowWhileDrafting: () => {
      moved = true;
    },
    spoofAddressBar: () => {
      contentFlag = true;
    },
    omitNativeContentFlag: () => {
      contentFlag = undefined;
    },
    showPrivateToolbar: () => {
      privateToolbar = true;
    },
    truncateRawTree: () => {
      rawTruncated = true;
    },
    truncateTree: () => {
      truncated = true;
    },
    duplicateAddressBar: () => {
      duplicated = true;
    },
    firstReadback: (result: typeof firstReadback) => {
      firstReadback = result;
    },
    enableDirectWrite: () => {
      directWrite = true;
    },
    refuseDraft: () => {
      declineDraft = true;
    },
  };
}

beforeEach(() => vi.resetAllMocks());

test.each([
  "http://example.test",
  "https://user:pass@example.test",
  "https://@example.test",
  "https://example.test\\@different.test",
  "https://example.test/a b",
  "https://example.test/%0Aend",
  "https://%65xample.test/",
  "https://127.000.0.1/",
])("rejects ambiguous or non-HTTPS navigation to %s", (unsafe) => {
  expect(() => parseDailyBrowserArguments({ ...open, url: unsafe })).toThrow();
  expect(parseDailyBrowserArguments(open)).toEqual(open);
});

test("same-URL page identity belongs only to its original PID and window", async () => {
  const f = fixture();
  f.setDocument(url);
  const original = { ...target, title: "A private page title", visibility: "on_screen" as const };
  const signal = new AbortController().signal;
  const identity = await pageIdentity(original, guard, signal);
  for (const window of [
    original,
    { ...original, window_id: original.window_id + 1 },
    { ...original, pid: original.pid + 1 },
  ]) {
    const state = await f.driver("get_window_state", window);
    const own = await pageIdentity(window, guard, signal);
    expect(selectedPage(window, state, own)).toMatchObject({ url });
    if (window !== original) expect(selectedPage(window, state, identity)).toBeUndefined();
  }
  f.close();
});

test("discovery returns only verified native daily Chrome IDs, without titles", async () => {
  const f = fixture();
  f.setWindows([chromeWindow(), chromeWindow(8, 81), chromeWindow(7, 72)]);
  const result = await f.discover();
  expect(JSON.parse(result.text)).toMatchObject({
    action: "discover",
    windows: [{ ...target, visibility: "on_screen", chrome_profile_sign_in: "unknown" }],
    website_sign_in: "unverified",
  });
  expect(f.driver.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(1);
  expect(f.borrow).toHaveBeenCalledExactlyOnceWith(
    "fixture-driver",
    "daily-launch",
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.closeConnections).not.toHaveBeenCalled();
  f.close();
  expect(f.closeConnections).toHaveBeenCalledOnce();
});

test("discovers the Windows driver's minimized native Chrome window without attempting navigation", async () => {
  const f = fixture();
  f.setWindows([{ ...chromeWindow(), minimized: true, is_on_screen: false }]);
  f.omitNativeContentFlag();
  expect(JSON.parse((await f.discover()).text)).toMatchObject({
    action: "discover",
    windows: [{ ...target, visibility: "minimized", chrome_profile_sign_in: "unknown" }],
    website_sign_in: "unverified",
  });
  f.driver.mockClear();
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({
    result: "window_not_ready",
    window: { ...target, visibility: "minimized" },
  });
  expect(f.driver.mock.calls.map(([name]) => name)).toEqual(["list_windows"]);
  expect(f.borrow).toHaveBeenNthCalledWith(
    2,
    "fixture-driver",
    "daily-navigation",
    expect.any(AbortSignal),
    expect.any(Function),
  );
  f.setWindows([chromeWindow()]);
  await f.discover(target);
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ result: "navigation_confirmed" });
});

test.each(["page textbox", "private toolbar", "truncated tree"])(
  "does not verify ordinary Chrome with a %s in a Windows driver reply",
  async (variant) => {
    const f = fixture();
    f.omitNativeContentFlag();
    if (variant === "page textbox") f.spoofAddressBar();
    else if (variant === "private toolbar") f.showPrivateToolbar();
    else f.truncateTree();
    expect(JSON.parse((await f.discover()).text)).toEqual({
      action: "discover",
      windows: [],
      unverified_window_count: 1,
      selection_guidance: expect.stringContaining("Unknown does not mean signed out"),
      website_sign_in: "unverified",
    });
    await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  },
);

const accountsMenu = { role: "Menu", label: "Accounts and sync, private profile name", depth: 1 };
const accountControl = (label: string, depth = 2) => ({
  role: "Button",
  label,
  depth,
  enabled: true,
});

test("orders daily Chrome by explicit native profile status and keeps other installs outside discovery", async () => {
  const f = fixture();
  const signedOut = chromeWindow(target.pid, 101);
  const signedIn = chromeWindow(target.pid, 102);
  const missing = chromeWindow(target.pid, 103);
  const dedicated = chromeWindow(7, 104);
  f.setWindows([signedOut, chromeWindow(), dedicated, signedIn, missing]);
  f.profileControls(signedOut.window_id, [accountsMenu, accountControl("Sign in to Chrome")]);
  f.profileControls(signedIn.window_id, [accountsMenu, accountControl("Sign out of Chrome")]);
  f.profileControls(dedicated.window_id, [accountsMenu, accountControl("Sign out of Chrome")]);
  const discovery = await f.discover();
  expect(JSON.parse(discovery.text)).toMatchObject({
    windows: [
      { pid: target.pid, window_id: signedIn.window_id, chrome_profile_sign_in: "signed_in" },
      { ...target, chrome_profile_sign_in: "unknown" },
      { pid: target.pid, window_id: missing.window_id, chrome_profile_sign_in: "unknown" },
      { pid: target.pid, window_id: signedOut.window_id, chrome_profile_sign_in: "signed_out" },
    ],
    website_sign_in: "unverified",
  });
  expect(discovery.text).not.toContain("private profile name");
  expect(
    f.driver.mock.calls.every(
      ([name, args]) =>
        name === "list_windows" || (name === "get_window_state" && args.pid === target.pid),
    ),
  ).toBe(true);
  await f.discover(target);
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({
    result: "navigation_confirmed",
    window: target,
  });
});

test.each([
  [
    "web imitation",
    [
      { ...accountsMenu, in_web_content: true },
      { ...accountControl("Sign out of Chrome"), in_web_content: true },
    ],
  ],
  ["avatar without an account menu", [accountControl("Sign out of Chrome", 1)]],
  ["an email address", [accountsMenu, accountControl("person@example.test")]],
  [
    "another profile's display name",
    [
      accountsMenu,
      { role: "Group", label: "Other Chrome profiles", depth: 2 },
      accountControl("Sign in to Chrome", 3),
    ],
  ],
  [
    "conflicting signals",
    [accountsMenu, accountControl("Sign in to Chrome"), accountControl("Sign out of Chrome")],
  ],
  ["a pending sign-in", [accountsMenu, accountControl("Remove account from Chrome")]],
] as const)("does not infer the active profile login from %s", async (_name, controls) => {
  const f = fixture();
  f.profileControls(target.window_id, [...controls]);
  expect(JSON.parse((await f.discover()).text)).toMatchObject({
    windows: [{ ...target, chrome_profile_sign_in: "unknown" }],
    website_sign_in: "unverified",
  });
});

test("a picker returned after startup invalidates prior discoveries without waiting on the user", async () => {
  const f = fixture();
  await f.discover();
  f.driver.mockClear();
  vi.mocked(launchDailyChrome).mockImplementationOnce(
    async (_client, _signal, check, dispatched) => {
      check();
      dispatched();
      return pickerResult;
    },
  );
  expect(JSON.parse((await f.launch()).text)).toMatchObject({
    windows: [],
    picker: pickerResult.picker,
    selection_guidance: expect.stringMatching(/computer_use.capture.*verified profileSide/),
    website_sign_in: "unverified",
  });
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(f.driver).not.toHaveBeenCalled();
});

test("an unconfirmed launch cannot be bypassed through discovery or another launch with no side", async () => {
  const f = fixture();
  await f.discover();
  f.driver.mockClear();
  vi.mocked(launchDailyChrome).mockImplementationOnce(
    async (_client, _signal, _check, dispatch) => {
      dispatch();
      return { status: "unconfirmed", message: "No effect confirmed" };
    },
  );
  expect(JSON.parse((await f.launch()).text)).toMatchObject({
    windows: [],
    website_sign_in: "unverified",
  });
  expect(JSON.parse((await f.discover()).text)).toMatchObject({ windows: [] });
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.launch()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(launchDailyChrome).toHaveBeenCalledOnce();
  expect(f.driver).not.toHaveBeenCalled();
});

const alternate = { pid: target.pid, window_id: target.window_id + 1 };

const pickerResult = {
  status: "unconfirmed" as const,
  message: "Verified profile selector",
  recovery: { kind: "picker" as const, window: target, layout: "fixture-layout" },
  picker: { ...target, candidates: [{ index: 1, label: "Option 1", side: "right" as const }] },
};

test("a picker side must follow observation and cannot fall back to a different window", async () => {
  const f = fixture();
  await f.discover();
  f.driver.mockClear();
  await expect(f.launchProfile()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(launchDailyChrome).not.toHaveBeenCalled();
  expect(f.discoveryScope()).toContain("ordinary-chrome");
  vi.mocked(launchDailyChrome).mockResolvedValueOnce(pickerResult);
  expect(JSON.parse((await f.launch()).text)).toMatchObject({
    windows: [],
    picker: pickerResult.picker,
  });
  expect(f.discoveryScope()).toBeUndefined();
  expect(JSON.parse((await f.discover()).text)).toMatchObject({ windows: [] });
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(f.driver).not.toHaveBeenCalled();

  f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
  vi.mocked(launchDailyChrome).mockResolvedValueOnce({
    status: "confirmed",
    window: target,
    message: "Profile verified",
  });
  expect(JSON.parse((await f.launchProfile()).text)).toMatchObject({ windows: [target] });
  expect(launchDailyChrome).toHaveBeenLastCalledWith(
    expect.objectContaining({ call: f.driver }),
    expect.any(AbortSignal),
    expect.any(Function),
    expect.any(Function),
    "right",
    pickerResult.recovery,
    undefined,
    undefined,
  );
  f.profileControls(target.window_id + 1, [accountsMenu, accountControl("Sign out of Chrome")]);
  expect(JSON.parse((await f.discover()).text)).toMatchObject({
    windows: [{ ...target, chrome_profile_sign_in: "unknown" }],
  });
  expect(f.driver.mock.calls.filter(([name]) => name === "get_window_state")).toHaveLength(1);
  await expect(f.navigate(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ window: target });
});

test("numbered picker choices are limited to candidates observed this turn", async () => {
  const f = fixture();
  await expect(f.launchByIndex(2)).rejects.toMatchObject({ code: "computer_stopped" });
  const numbered = {
    ...pickerResult,
    picker: {
      ...target,
      candidates: [
        { index: 1, label: "Option 1" },
        { index: 2, label: "Option 2" },
      ],
    },
  };
  vi.mocked(launchDailyChrome).mockResolvedValueOnce(numbered);
  expect(JSON.parse((await f.launch()).text).picker).toEqual(numbered.picker);
  await expect(f.launchByIndex(3)).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.launchProfile()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(launchDailyChrome).toHaveBeenCalledOnce();
  vi.mocked(launchDailyChrome).mockResolvedValueOnce({
    status: "confirmed",
    window: target,
    message: "Profile verified",
  });
  expect(JSON.parse((await f.launchByIndex(2)).text).windows).toEqual([target]);
  expect(vi.mocked(launchDailyChrome).mock.lastCall?.slice(4)).toEqual([
    2,
    numbered.recovery,
    undefined,
    undefined,
  ]);
});

test("profileIndex accepts only a single picker selector and integers from 1 to 4", () => {
  for (const options of [
    { profileIndex: 0 },
    { profileIndex: 5 },
    { profileIndex: 1.5 },
    { profileIndex: "2" },
    { profileIndex: 1, profileSide: "left" },
  ]) {
    expect(() => parseDailyBrowserArguments({ action: "launch", ...options })).toThrow();
  }
  for (const profileIndex of [1, 4])
    expect(parseDailyBrowserArguments({ action: "launch", profileIndex })).toEqual({
      action: "launch",
      profileIndex,
    });
});

test.each(["confirmed", "already_open", "redirect", "replaced", "lost_reply", "declined"] as const)(
  "reports a batched user page read using its original navigation evidence (%s)",
  async (scenario) => {
    const f = fixture();
    const router = createBrowserRouter({ resolveDriver: f.resolveDriver });
    const signal = new AbortController().signal;
    const approve = vi.fn(async () => guard);
    const call = (actions: object[]) => {
      const request = parseBrowserToolArguments({ profile: "user", actions });
      if (request.kind !== "user") throw new Error("Expected user Chrome");
      return router.call(request, signal, approve);
    };
    const nativeCalls = (action: string) => f.driver.mock.calls.filter(([name]) => name === action);
    const projectedReads = () =>
      nativeCalls("get_window_state").filter(([, args]) => typeof args.query === "string");
    const actions = [
      { action: "goto_url", ...target, url, delivery_mode: "background" },
      { action: "page_info", ...target },
    ];
    try {
      if (scenario === "already_open") f.setDocument(url);
      if (scenario === "redirect" || scenario === "replaced") f.firstReadback(scenario);
      if (scenario === "lost_reply") f.setSubmission("lost_reply");
      await call([{ action: "discover" }]);
      approve.mockClear();
      f.driver.mockClear();
      if (scenario === "declined") {
        approve.mockRejectedValueOnce(new DesktopToolError("declined"));
        await expect(call(actions)).rejects.toMatchObject({ code: "declined" });
        expect(f.driver).not.toHaveBeenCalled();
      } else {
        const response = JSON.parse((await call(actions)).text);
        if (scenario === "confirmed" || scenario === "already_open") {
          expect(response).toMatchObject({
            result: scenario === "confirmed" ? "navigation_confirmed" : scenario,
            page_info: { status: "completed", window: target, url },
          });
        } else {
          expect(response).toMatchObject({
            result: "navigation_unverified",
            page_info: { status: "skipped", reason: "navigation_unverified" },
          });
        }
        expect(nativeCalls("press_key")).toHaveLength(scenario === "already_open" ? 0 : 1);
        expect(projectedReads()).toHaveLength(
          scenario === "already_open" || scenario === "lost_reply" ? 0 : 1,
        );
      }
      expect(approve).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/PID 9.*HWND 99.*https:\/\/example\.test/),
        ["navigate", "read"],
        JSON.stringify(actions, null, 2),
        signal,
        expect.objectContaining({ purpose: expect.stringContaining(url) }),
      );
      if (scenario === "lost_reply") {
        f.setDocument(url);
        await call([{ action: "discover", ...target }]);
        f.driver.mockClear();
        expect(JSON.parse((await call(actions)).text)).toMatchObject({
          result: "already_open",
          page_info: { status: "completed", window: target, url },
        });
        for (const name of ["click", "set_value", "press_key"]) {
          expect(nativeCalls(name)).toHaveLength(0);
        }
        expect(projectedReads()).toHaveLength(1);
      }
    } finally {
      router.close();
    }
  },
);

test("declining a launch leaves the original verified Chrome window available", async () => {
  const f = fixture();
  f.setNativeTabCount(1);
  const router = createBrowserRouter({ resolveDriver: f.resolveDriver });
  const signal = new AbortController().signal;
  const approve = vi.fn(async () => guard);
  const decline = vi.fn(async () => {
    throw new DesktopToolError("declined");
  });
  const call = (action: Record<string, unknown>, permission = approve) => {
    const request = parseBrowserToolArguments({ profile: "user", actions: [action] });
    if (request.kind !== "user") throw new Error("Expected user Chrome");
    return router.call(request, signal, permission);
  };
  try {
    expect(JSON.parse((await call({ action: "discover" })).text).windows).toMatchObject([target]);
    await expect(call({ action: "launch" }, decline)).rejects.toMatchObject({ code: "declined" });
    expect(launchDailyChrome).not.toHaveBeenCalled();
    const page = await call({ action: "page_info", ...target });
    expect(JSON.parse(page.text)).toMatchObject({ action: "page_info", window: target });
  } finally {
    router.close();
  }
});

test.each(["page_info", "discover"] as const)(
  "first daily Chrome %s with an unobserved pair reports the missing evidence before dispatch",
  async (action) => {
    const f = fixture();
    f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
    const router = createBrowserRouter({ resolveDriver: f.resolveDriver });
    const signal = new AbortController().signal;
    const approve = vi.fn(async () => guard);
    const markDispatched = vi.fn();
    const call = (entry: Record<string, unknown>) => {
      const request = parseBrowserToolArguments({ profile: "user", actions: [entry] });
      if (request.kind !== "user") throw new Error("Expected user Chrome");
      return router.call(request, signal, approve, undefined, undefined, markDispatched);
    };
    try {
      const error: unknown = await call({ action, ...alternate }).catch(
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({ code: "daily_chrome_window_unverified" });
      if (!(error instanceof DesktopToolError))
        throw new Error("Expected a fixed desktop tool error");
      expect(desktopToolErrorMessage(error.code)).toBe(
        "No daily Chrome window has been verified for this turn. This request was not dispatched. Discover without pid or window_id lists candidates; if there are multiple, recheck the intended pair with discover before page_info.",
      );
      await expect(call({ action, ...alternate })).rejects.toMatchObject({
        code: "computer_stopped",
      });
      expect(approve).not.toHaveBeenCalled();
      expect(f.resolveDriver).not.toHaveBeenCalled();
      expect(f.borrow).not.toHaveBeenCalled();
      expect(markDispatched).not.toHaveBeenCalled();

      const initial = JSON.parse((await call({ action: "discover" })).text);
      expect(initial.windows).toMatchObject([target, alternate]);
      await expect(call({ action: "page_info", ...alternate })).rejects.toMatchObject({
        code: "computer_stopped",
      });
      expect(
        JSON.parse((await call({ action: "discover", ...alternate })).text).windows,
      ).toMatchObject([alternate]);
      await expect(call({ action: "page_info", ...target })).rejects.toMatchObject({
        code: "computer_stopped",
      });
      expect(JSON.parse((await call({ action: "page_info", ...alternate })).text)).toMatchObject({
        action: "page_info",
        window: alternate,
        url: "https://old.test/",
      });
      expect(approve).toHaveBeenCalledTimes(3);
      expect(markDispatched).not.toHaveBeenCalled();
      expect(
        f.driver.mock.calls.every(
          ([name]) => name === "list_windows" || name === "get_window_state",
        ),
      ).toBe(true);
    } finally {
      router.close();
    }
  },
);

test("the desktop protocol renders the private-safe first daily read failure and allows verified recovery", async () => {
  const f = fixture();
  f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
  const authorize = vi.fn<AuthorizeComputerAction>().mockResolvedValue(guard);
  const computer = createComputerTurn({
    runtime: { resolveDriver: f.resolveDriver, exclusive: (signal, run) => run(signal) },
    direct: (_, signal, run) => run(authorize, signal),
  });
  const tools = createDesktopToolTurn("thread", new Set(["browser_exec"]), (request, signal) =>
    computer.step(request, signal),
  );
  tools.bind("turn");
  const signal = new AbortController().signal;
  const call = (callId: string, action: Record<string, unknown>) =>
    tools.request(
      {
        threadId: "thread",
        turnId: "turn",
        callId,
        tool: "browser_exec",
        arguments: { profile: "user", actions: [action] },
      },
      signal,
    );
  const page = { action: "page_info", ...alternate };
  try {
    const failure = {
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "No daily Chrome window has been verified for this turn. This request was not dispatched. Discover without pid or window_id lists candidates; if there are multiple, recheck the intended pair with discover before page_info.",
        },
      ],
    };
    // Assert the entire model-facing result: no argument values, title, URL, or driver details.
    await expect(call("initial-read", page)).resolves.toEqual(failure);
    expect(authorize).not.toHaveBeenCalled();
    expect(f.resolveDriver).not.toHaveBeenCalled();
    expect(f.borrow).not.toHaveBeenCalled();
    expect(f.driver).not.toHaveBeenCalled();

    await expect(call("discover", { action: "discover" })).resolves.toMatchObject({
      success: true,
    });
    await expect(call("verify", { action: "discover", ...alternate })).resolves.toMatchObject({
      success: true,
    });
    // The rejected call is not replayed after verification; a new call can read the page.
    await expect(call("initial-read", page)).resolves.toEqual(failure);
    expect(authorize).toHaveBeenCalledTimes(2);
    const result = await call("verified-read", page);
    expect(result.success).toBe(true);
    expect(JSON.parse(result.contentItems[0].text)).toMatchObject({
      action: "page_info",
      window: alternate,
      url: "https://old.test/",
    });
    expect(authorize).toHaveBeenCalledTimes(3);
    expect(launchDailyChrome).not.toHaveBeenCalled();
  } finally {
    tools.close();
    computer.close();
  }
});

test.each(["declined", "computer_authorization_expired"] as const)(
  "after daily Chrome discovery suffers %s, target failures retain the generic error",
  async (code) => {
    const f = fixture();
    const router = createBrowserRouter({ resolveDriver: f.resolveDriver });
    const signal = new AbortController().signal;
    const guardFailure = () => {
      throw new DesktopToolError(code);
    };
    const permission = vi.fn(async () => {
      if (code === "declined") guardFailure();
      return guardFailure;
    });
    const call = (entry: Record<string, unknown>) => {
      const request = parseBrowserToolArguments({ profile: "user", actions: [entry] });
      if (request.kind !== "user") throw new Error("Expected user Chrome");
      return router.call(request, signal, permission);
    };
    try {
      await expect(call({ action: "discover" })).rejects.toMatchObject({ code });
      await expect(call({ action: "page_info", ...target })).rejects.toMatchObject({
        code: "computer_stopped",
      });
      expect(permission).toHaveBeenCalledOnce();
      expect(f.resolveDriver).not.toHaveBeenCalled();
    } finally {
      router.close();
    }
  },
);

test("ordinary discovery lists both candidates and requires an exact recheck before reading or navigating", async () => {
  const f = fixture();
  f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
  const discovery = JSON.parse((await f.discover()).text);
  expect(discovery.windows).toMatchObject([target, alternate]);
  f.driver.mockClear();
  await expect(f.pageInfo()).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.pageInfo(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.navigate(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  expect(f.driver).not.toHaveBeenCalled();
  expect(JSON.parse((await f.discover(target)).text).windows).toMatchObject([target]);
  await expect(f.pageInfo(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.navigate(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  expect(JSON.parse((await f.pageInfo()).text)).toMatchObject({
    action: "page_info",
    window: target,
    url: "https://old.test/",
    website_sign_in: "unverified",
  });
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ window: target });
  expect(discovery.selection_guidance).toContain("page_info or goto_url");
  expect(discovery.selection_guidance).toContain("exact pid and window_id");
});

test("after an ambiguous launch, only a freshly verified explicit window can receive input", async () => {
  const f = fixture();
  f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
  vi.mocked(launchDailyChrome).mockResolvedValueOnce({
    status: "unconfirmed",
    message: "Multiple possible windows",
    recovery: { kind: "choose_window" },
  });
  expect(JSON.parse((await f.launch()).text)).toMatchObject({
    windows: [],
    selection_guidance: expect.stringContaining("exact pid and window_id"),
  });
  expect(JSON.parse((await f.discover()).text).windows).toHaveLength(2);
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(JSON.parse((await f.discover(target)).text).windows).toMatchObject([target]);
  await expect(f.navigate(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ window: target });
  expect(launchDailyChrome).toHaveBeenCalledOnce();
});

test("an uncertain picker click allows a read of the original window and cannot be replayed", async () => {
  const f = fixture();
  f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
  vi.mocked(launchDailyChrome).mockResolvedValueOnce(pickerResult);
  await f.launch();
  vi.mocked(launchDailyChrome).mockResolvedValueOnce({
    status: "unconfirmed",
    message: "Click not verified",
    recovery: { kind: "verify_selection", window: target },
  });
  await f.launchProfile();
  await expect(f.launchProfile()).rejects.toMatchObject({ code: "computer_stopped" });
  const discovered = JSON.parse((await f.discover()).text);
  expect(discovered.windows).toMatchObject([target]);
  expect(discovered.selection_guidance).toContain("the same window");
  await expect(f.discover(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(JSON.parse((await f.discover(target)).text).windows).toMatchObject([target]);
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ window: target });
  expect(launchDailyChrome).toHaveBeenCalledTimes(2);
});

test("a confirmed profile window stays pinned after it disappears", async () => {
  const f = fixture();
  f.setWindows([chromeWindow(), chromeWindow(alternate.pid, alternate.window_id)]);
  vi.mocked(launchDailyChrome).mockResolvedValueOnce(pickerResult);
  await f.launch();
  vi.mocked(launchDailyChrome).mockResolvedValueOnce({
    status: "confirmed",
    window: target,
    message: "Profile verified",
  });
  expect(JSON.parse((await f.launchProfile()).text)).toMatchObject({ windows: [target] });
  expect(JSON.parse((await f.discover()).text)).toMatchObject({ windows: [target] });
  f.setWindows([chromeWindow(alternate.pid, alternate.window_id)]);
  expect(JSON.parse((await f.discover()).text)).toMatchObject({ windows: [] });
  await expect(f.navigate(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  await expect(f.launch()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(launchDailyChrome).toHaveBeenCalledTimes(2);
});

test("discovery does not treat a generic Chrome selector with a tab list as a normal window", async () => {
  const f = fixture();
  f.driver.mockResolvedValueOnce({ windows: [{ ...chromeWindow(), title: "Google Chrome" }] });
  f.driver.mockResolvedValueOnce({
    ...target,
    window_title: "Google Chrome",
    elements: [
      { role: "TabList", in_web_content: false },
      { role: "Document", label: "Who's using Chrome?" },
      { role: "Edit", label: "Address and search bar" },
    ],
  });
  expect(JSON.parse((await f.discover()).text)).toMatchObject({ windows: [] });
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
});

test("focuses and navigates the captured native address bar with fresh element tokens", async () => {
  const f = fixture();
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(f.resolveDriver).not.toHaveBeenCalled();
  await f.discover();
  const result = await f.navigate();
  expect(JSON.parse(result.text)).toMatchObject({ result: "navigation_confirmed", window: target });
  expect(result.text).not.toContain(url);
  expect(f.dailyVisualPage()).toMatchObject({ state: "confirmed", url });
  expect(f.driver.mock.calls.filter(([name]) => name === "press_key")).toHaveLength(1);
});

test("uses a complete projected address snapshot if a large page truncates the raw tree", async () => {
  const f = fixture();
  f.truncateRawTree();
  await f.discover();
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ result: "navigation_confirmed" });
  expect(f.driver.mock.calls.filter(([name]) => name === "press_key")).toHaveLength(1);
});

test.each([
  ["click", "tab"],
  ["set_value", "document"],
] as const)(
  "stops before Enter when %s is followed by replacement of the %s in the same window",
  async (action, type) => {
    const f = fixture();
    f.changePageAfter(action, type);
    await f.discover();
    await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
    expect(f.driver.mock.calls.some(([name]) => name === "press_key")).toBe(false);
  },
);

test.each(["tab", "document"] as const)(
  "retires native bindings when the same URL gets a new %s identity",
  async (type) => {
    const f = fixture();
    await f.discover();
    await f.navigate();
    const page = f.dailyVisualPage();
    if (page?.state !== "confirmed") throw new Error("Expected the observed page");
    f.replacePage(type);
    await expect(page.revalidate(new AbortController().signal, guard)).rejects.toMatchObject({
      code: "computer_stopped",
    });
    expect(f.dailyVisualPage()).toEqual({ state: "unverified" });
  },
);

test("keeps a lost submission read-only in a new session and does not pin reused window IDs", async () => {
  const ledger = createNavigationLedger();
  const first = fixture(ledger);
  first.setSubmission("lost_reply");
  await first.discover();
  expect(JSON.parse((await first.navigate()).text)).toMatchObject({
    result: "navigation_unverified",
  });
  first.close();
  const second = fixture(ledger);
  await second.discover();
  second.setWindows([{ ...chromeWindow(), minimized: true, is_on_screen: false }]);
  expect(JSON.parse((await second.navigate()).text)).toMatchObject({
    result: "window_not_ready",
    do_not_replay: true,
  });
  second.setWindows([chromeWindow()]);
  await second.discover();
  expect(JSON.parse((await second.navigate()).text)).toMatchObject({
    result: "navigation_unverified",
  });
  expect(second.driver.mock.calls.some(([name]) => name === "press_key")).toBe(false);
  second.close();
  const third = fixture(ledger, "replacement instance");
  await third.discover();
  expect(JSON.parse((await third.navigate()).text)).toMatchObject({
    result: "navigation_confirmed",
  });
  expect(third.driver.mock.calls.filter(([name]) => name === "press_key")).toHaveLength(1);
});

test("observation rechecks a single exact daily page and retires the generation after a page change", async () => {
  const f = fixture();
  f.setNativeTabCount(1);
  await f.discover();
  await f.navigate();
  const page = f.dailyVisualPage();
  expect(page).toMatchObject({ state: "confirmed", url });
  if (page?.state !== "confirmed") throw new Error("Expected the observed page");
  await page.revalidate(new AbortController().signal, guard);
  f.setDocument("https://different.test/");
  await expect(page.revalidate(new AbortController().signal, guard)).rejects.toMatchObject({
    code: "computer_stopped",
  });
  f.setDocument(url);
  expect(f.dailyVisualPage()).toEqual({ state: "unverified" });
  await expect(page.revalidate(new AbortController().signal, guard)).rejects.toMatchObject({
    code: "computer_stopped",
  });
  await f.discover();
  await f.navigate();
  expect(f.dailyVisualPage()).toMatchObject({
    state: "confirmed",
    url,
    generation: expect.not.stringMatching(page.generation),
  });
  expect(f.driver.mock.calls.filter(([name]) => name === "press_key")).toHaveLength(1);
});

test("conflicting capture metadata retires a binding even when rechecks see the original page", async () => {
  const f = fixture();
  f.setNativeTabCount(1);
  await f.discover();
  await f.navigate();
  const page = f.dailyVisualPage();
  if (page?.state !== "confirmed") throw new Error("Expected the observed page");
  await page.revalidate(new AbortController().signal, guard);
  expect(page.matchesCapture?.({ window_title: "Another page - Google Chrome" })).toBe(false);
  expect(f.dailyVisualPage()).toEqual({ state: "unverified" });
});

test("page_info verifies an already open page in a multi-tab window without navigation", async () => {
  const f = fixture();
  f.setNativeTabSelections(false, true, false);
  f.setDocument(url);
  await expect(f.pageInfo()).rejects.toMatchObject({ code: "daily_chrome_window_unverified" });
  expect(f.resolveDriver).not.toHaveBeenCalled();
  await f.discover();
  expect(f.dailyVisualPage()).toEqual({ state: "unverified" });
  expect(
    f.driver.mock.calls.some(([name, args]) => name === "get_window_state" && args.query),
  ).toBe(false);
  await expect(f.pageInfo(alternate)).rejects.toMatchObject({ code: "computer_stopped" });
  expect(JSON.parse((await f.pageInfo()).text)).toMatchObject({
    action: "page_info",
    window: target,
    url,
    selection_guidance: expect.stringMatching(/browser_exec with profile=user.*capture_screenshot/),
  });
  expect(
    f.driver.mock.calls.every(([name]) => name === "list_windows" || name === "get_window_state"),
  ).toBe(true);
  const page = f.dailyVisualPage();
  if (page?.state !== "confirmed") throw new Error("Expected the observed page");
  await page.revalidate(new AbortController().signal, guard);
  // Even a different tab at the same URL must retire the earlier observation.
  f.setNativeTabSelections(true, false, false);
  await expect(page.revalidate(new AbortController().signal, guard)).rejects.toMatchObject({
    code: "computer_stopped",
  });
  expect(f.dailyVisualPage()).toEqual({ state: "unverified" });
});

test("an explicit read of the same page retires the earlier capture generation", async () => {
  const f = fixture();
  await f.discover();
  await f.navigate();
  const before = f.dailyVisualPage();
  if (before?.state !== "confirmed") throw new Error("Expected the observed page");
  await f.pageInfo();
  const after = f.dailyVisualPage();
  expect(after).toMatchObject({
    state: "confirmed",
    url,
    generation: expect.not.stringMatching(before.generation),
  });
  await expect(before.revalidate(new AbortController().signal, guard)).rejects.toMatchObject({
    code: "computer_stopped",
  });
});

test.each([
  ["no selected tab", [false, false]],
  ["more than one selected tab", [true, true]],
  ["an unknown selection state", [undefined, true]],
] as const)("page_info fails closed with %s", async (_, selection) => {
  const f = fixture();
  f.setNativeTabSelections(...selection);
  f.setDocument(url);
  await f.discover();
  await expect(f.pageInfo()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(f.dailyVisualPage()).toEqual({ state: "unverified" });
});

test.each([
  ["delayed", "navigation_confirmed", 2],
  ["replaced", "navigation_unverified", 1],
  ["redirect", "navigation_unverified", 1],
] as const)(
  "readback distinguishes %s from an exact settled document without replay",
  async (status, result, reads) => {
    const f = fixture();
    f.firstReadback(status);
    await f.discover();
    expect(JSON.parse((await f.navigate()).text)).toMatchObject({
      result,
      window: target,
      ...(result === "navigation_unverified"
        ? {
            do_not_replay: true,
            selection_guidance: expect.stringContaining(
              "read-only verification in the original window",
            ),
          }
        : { selection_guidance: expect.stringContaining("capture_screenshot") }),
    });
    expect(f.driver.mock.calls.filter(([name]) => name === "press_key")).toHaveLength(1);
    expect(
      f.driver.mock.calls.filter(([name, args]) => name === "get_window_state" && args.query),
    ).toHaveLength(reads);
  },
);

test.each(["delayed", "missing", "redirect", "replaced"] as const)(
  "page_info bounds read-only recovery for %s",
  async (status) => {
    const f = fixture();
    await f.discover();
    f.firstReadback(status);
    const recover = status === "delayed" || status === "missing";
    if (recover) expect(JSON.parse((await f.pageInfo()).text).action).toBe("page_info");
    else await expect(f.pageInfo()).rejects.toMatchObject({ code: "computer_stopped" });
    expect(
      f.driver.mock.calls.filter(([name, args]) => name === "get_window_state" && args.query),
    ).toHaveLength(recover ? 2 : 1);
    expect(
      f.driver.mock.calls.every(([name]) => ["get_window_state", "list_windows"].includes(name)),
    ).toBe(true);
  },
);

test.each([true, false])(
  "direct address write avoids a focus click and never retries a refused draft (refused=%s)",
  async (refused) => {
    const f = fixture();
    f.enableDirectWrite();
    if (refused) f.refuseDraft();
    await f.discover();
    if (refused) await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
    else expect(JSON.parse((await f.navigate()).text).result).toBe("navigation_confirmed");
    expect(
      f.driver.mock.calls
        .map(([name]) => name)
        .filter((name) => !["list_windows", "get_window_state"].includes(name)),
    ).toEqual(refused ? ["set_value"] : ["set_value", "press_key"]);
  },
);

test.each([1, 2])(
  "only rereads a transient missing document after omnibox focus (%i missing snapshots)",
  async (count) => {
    const f = fixture();
    await f.discover();
    f.omitFocusedUrl(count);
    if (count === 1)
      expect(JSON.parse((await f.navigate()).text).result).toBe("navigation_confirmed");
    else await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
    expect(
      f.driver.mock.calls
        .map(([name]) => name)
        .filter((name) => ["click", "set_value", "press_key"].includes(name)),
    ).toEqual(count === 1 ? ["click", "set_value", "press_key"] : ["click"]);
  },
);

test("rechecks the exact staged address and uses one foreground Enter only after the driver refuses background input", async () => {
  const f = fixture();
  f.refuseBackground();
  await f.discover();
  const result = JSON.parse((await f.navigate()).text);
  expect(result).toMatchObject({
    result: "navigation_confirmed",
    window: target,
    selection_guidance: expect.stringMatching(/browser_exec with profile=user.*capture_screenshot/),
  });
  const submits = f.driver.mock.calls.filter(([name]) => name === "press_key");
  expect(submits.map(([, args]) => args)).toMatchObject([
    { ...target, key: "return", delivery_mode: "background" },
    { ...target, key: "return", delivery_mode: "foreground" },
  ]);
  expect(submits[1]?.[1].element_token).not.toBe(submits[0]?.[1].element_token);
  expect(f.waitForForegroundIdle).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
});

test("explicit background Enter does not request foreground focus after refusal", async () => {
  const f = fixture();
  f.refuseBackground();
  await f.discover();
  await expect(f.navigate(target, url, "background")).rejects.toMatchObject({
    code: "computer_stopped",
  });
  expect(f.waitForForegroundIdle).not.toHaveBeenCalled();
  expect(
    f.driver.mock.calls
      .filter(([name]) => name === "press_key")
      .map(([, args]) => args.delivery_mode),
  ).toEqual(["background"]);
});

test("explicit foreground only changes Enter delivery; the address is staged in the background", async () => {
  const f = fixture();
  await f.discover();
  expect(JSON.parse((await f.navigate(target, url, "foreground")).text)).toMatchObject({
    result: "navigation_confirmed",
  });
  expect(f.waitForForegroundIdle).toHaveBeenCalledOnce();
  expect(
    f.driver.mock.calls
      .filter(([name]) => ["click", "set_value", "press_key"].includes(name))
      .map(([name, args]) => [name, args.delivery_mode]),
  ).toEqual([
    ["click", "background"],
    ["set_value", "background"],
    ["press_key", "foreground"],
  ]);
});

test.each([undefined, "foreground"] as const)(
  "busy desktop prevents foreground Enter in %s mode",
  async (mode) => {
    const f = fixture();
    f.refuseBackground();
    f.waitForForegroundIdle.mockResolvedValueOnce(false);
    await f.discover();
    const markDispatched = vi.fn();
    expect(JSON.parse((await f.navigate(target, url, mode, markDispatched)).text)).toMatchObject({
      result: "navigation_refused",
      code: "foreground_busy",
      dispatched: false,
      committed: "not_committed",
    });
    expect(
      f.driver.mock.calls
        .filter(([name]) => name === "press_key")
        .map(([, args]) => args.delivery_mode),
    ).toEqual(mode === undefined ? ["background"] : []);
    // Focusing and editing the address bar are effects even when Enter never runs.
    expect(markDispatched).toHaveBeenCalledTimes(mode === "foreground" ? 2 : 3);
  },
);

test("rechecks the staged address after waiting for idle before foreground Enter", async () => {
  const f = fixture();
  f.waitForForegroundIdle.mockImplementationOnce(async () => {
    f.changeStagedAddress();
    return true;
  });
  await f.discover();
  await expect(f.navigate(target, url, "foreground")).rejects.toMatchObject({
    code: "computer_stopped",
  });
  expect(f.driver.mock.calls.some(([name]) => name === "press_key")).toBe(false);
});

test.each([
  { dispatched: undefined },
  { route: "global_input" },
  { delivery_mode: "foreground" },
  { partial: true },
  { status: "success" },
  { verified: true },
  { dispatched: true },
  { success: true },
  { ok: true },
  { committed: "committed" },
  { delivered_chars: 1 },
])("does not send another Enter for a contradictory background refusal: %j", async (receipt) => {
  const f = fixture();
  f.refuseBackground(undefined, receipt);
  await f.discover();
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({
    result: "navigation_unverified",
    do_not_replay: true,
    window: target,
  });
  await f.discover(target);
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ result: "navigation_unverified" });
  expect(
    f.driver.mock.calls
      .filter(([name]) => name === "press_key")
      .map(([, args]) => args.delivery_mode),
  ).toEqual(["background"]);
});

test.each(["window", "draft"] as const)(
  "does not escalate when the staged %s changed after the background refusal",
  async (changed) => {
    const f = fixture();
    f.refuseBackground(changed);
    await f.discover();
    await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
    expect(
      f.driver.mock.calls
        .filter(([name]) => name === "press_key")
        .map(([, args]) => args.delivery_mode),
    ).toEqual(["background"]);
  },
);

test("does not count a staged address or embedded document as navigation after foreground Enter loses its reply", async () => {
  const f = fixture();
  f.refuseBackground();
  f.setNestedDocument(url);
  f.setSubmission("lost_reply");
  expect(JSON.parse((await f.discover()).text).windows).toMatchObject([target]);
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({
    result: "navigation_unverified",
    do_not_replay: true,
    window: target,
    selection_guidance:
      "The navigation outcome is unknown, not a confirmed failure. Do not resubmit the URL. For read-only verification in the original window, you can recheck its exact pid and window_id with discover if that candidate pair was returned this turn, then use page_info. This reports the current page, not whether the earlier navigation succeeded.",
  });
  const beforeReadback = f.driver.mock.calls.length;
  expect(JSON.parse((await f.discover(target)).text).windows).toMatchObject([target]);
  const readback = JSON.parse((await f.pageInfo()).text);
  expect(readback).toMatchObject({
    action: "page_info",
    window: target,
    url: "https://old.test/",
  });
  expect(readback).not.toHaveProperty("result");
  const readbackCalls = f.driver.mock.calls.slice(beforeReadback).map(([name]) => name);
  expect(readbackCalls).toContain("get_window_state");
  expect(
    readbackCalls.every((name) => name === "list_windows" || name === "get_window_state"),
  ).toBe(true);
  expect(
    f.driver.mock.calls
      .filter(([name]) => name === "press_key")
      .map(([, args]) => args.delivery_mode),
  ).toEqual(["background", "foreground"]);
});

test.each(["explicitly native", "unknown competing root"] as const)(
  "does not confirm navigation from an %s Document snapshot",
  async (reason) => {
    const f = fixture();
    f.blockDocumentProof(reason);
    await f.discover();
    expect(JSON.parse((await f.navigate()).text)).toMatchObject({
      result: "navigation_unverified",
      do_not_replay: true,
    });
  },
);

test.each([
  "spoofAddressBar",
  "duplicateAddressBar",
  "loseWindowWhileDrafting",
  "refuseDraft",
] as const)("does not press Enter when %s invalidates the native target", async (block) => {
  const f = fixture();
  await f.discover();
  f[block]();
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  expect(f.driver.mock.calls.some(([name]) => name === "press_key")).toBe(false);
});

test.each(["unverified", "lost_reply"] as const)(
  "does not replay Enter after re-discovery when the first submit is %s",
  async (status) => {
    const f = fixture();
    f.setSubmission(status);
    await f.discover();
    const result = await f.navigate();
    expect(JSON.parse(result.text)).toMatchObject({
      result: "navigation_unverified",
      do_not_replay: true,
      window: target,
    });
    await f.discover();
    expect(JSON.parse((await f.navigate()).text)).toMatchObject({
      result: "navigation_unverified",
      do_not_replay: true,
    });
    await f.discover(target);
    const normalizedAlias = url.replace("example.test", "EXAMPLE.TEST:443");
    f.setDocument(url);
    expect(JSON.parse((await f.navigate(target, normalizedAlias)).text)).toMatchObject({
      result: "already_open",
    });
    const submissions = () => f.driver.mock.calls.filter(([name]) => name === "press_key");
    expect(submissions()).toHaveLength(1);
    f.setDocument("https://old.test/");
    await f.discover(target);
    f.setSubmission("confirmed");
    expect(JSON.parse((await f.navigate(target, url)).text)).toMatchObject({
      result: "navigation_unverified",
    });
    expect(submissions()).toHaveLength(1);
    await f.discover(target);
    const distinct = url.replace("q=kept", "q=other");
    expect(JSON.parse((await f.navigate(target, distinct)).text)).toMatchObject({
      result: "navigation_confirmed",
    });
  },
);

test.each(["resolveDriver", "borrow"] as const)(
  "a failed %s revokes navigation eligibility but lets the user re-observe",
  async (failure) => {
    const f = fixture();
    await f.discover();
    f[failure].mockRejectedValueOnce(new DesktopToolError("unavailable"));
    await expect(f.launch()).rejects.toMatchObject({ code: "unavailable" });
    expect(launchDailyChrome).not.toHaveBeenCalled();
    expect(f.discoveryScope()).toBeTruthy();
    await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
    await f.discover(target);
    expect(JSON.parse((await f.navigate()).text)).toMatchObject({ result: "navigation_confirmed" });
  },
);

test.each(["before", "after"] as const)(
  "losing the launch transport %s dispatch only locks after input was sent",
  async (timing) => {
    const f = fixture();
    await f.discover();
    f.driver.mockClear();
    const launchModule = await vi.importActual<
      typeof import("@host/platform/windows/browser/cuaChromeLaunch.ts")
    >("@host/platform/windows/browser/cuaChromeLaunch.ts");
    vi.mocked(launchDailyChrome).mockImplementationOnce(launchModule.launchDailyChrome);
    const disconnected = new DesktopToolError("unavailable");
    if (timing === "before") {
      f.driver.mockRejectedValueOnce(disconnected);
    } else {
      f.driver
        .mockResolvedValueOnce({ windows: [] })
        .mockImplementationOnce(async (_name, _args, onDispatch) => {
          onDispatch?.();
          throw disconnected;
        });
    }
    await expect(f.launch()).rejects.toBe(disconnected);
    expect(f.driver.mock.calls.map(([name]) => name)).toEqual(
      timing === "before" ? ["list_windows"] : ["list_windows", "launch_app"],
    );
    if (timing === "before") {
      expect(f.discoveryScope()).toBeTruthy();
      await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
      await f.discover(target);
      expect(JSON.parse((await f.navigate()).text)).toMatchObject({
        result: "navigation_confirmed",
      });
    } else {
      expect(f.discoveryScope()).toBeUndefined();
      await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
      await expect(f.launch()).rejects.toMatchObject({ code: "computer_stopped" });
      expect(launchDailyChrome).toHaveBeenCalledOnce();
    }
  },
);

test.each(["missing", "changed"])(
  "a configured profile that is %s before dispatch cannot reuse prior navigation eligibility",
  async (kind) => {
    const f = fixture();
    await f.discover();
    const stale = new DesktopToolError("daily_chrome_profile_changed");
    const revalidate = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(stale);
    vi.mocked(launchDailyChrome).mockImplementationOnce(
      async (
        _client,
        _signal,
        _guard,
        _dispatch,
        selection,
        _retry,
        configured,
        verifyBeforeSpawn,
      ) => {
        expect(selection).toBeUndefined();
        expect(configured).toEqual({ mode: "fixed", profileId: "Profile 2" });
        expect(verifyBeforeSpawn).toBe(revalidate);
        if (kind === "changed") await verifyBeforeSpawn?.();
        return { status: "unconfirmed", message: "No configured profile" };
      },
    );
    const running = f.launch({ profile: { id: "Profile 2", name: "Work" }, revalidate });
    if (kind === "changed") await expect(running).rejects.toBe(stale);
    else expect(JSON.parse((await running).text)).toMatchObject({ windows: [] });
    await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
    expect(f.discoveryScope()).toBeTruthy();
    expect(JSON.parse((await f.discover(target)).text).windows).toMatchObject([target]);
    expect(JSON.parse((await f.navigate()).text)).toMatchObject({ result: "navigation_confirmed" });
  },
);

test("can navigate after re-discovery when the driver confirms Enter did not submit", async () => {
  const f = fixture();
  f.setSubmission("not_committed");
  await f.discover();
  await expect(f.navigate()).rejects.toMatchObject({ code: "computer_stopped" });
  await f.discover(target);
  f.setSubmission("confirmed");
  expect(JSON.parse((await f.navigate()).text)).toMatchObject({ result: "navigation_confirmed" });
});

test.each([false, true])(
  "revalidates the existing single-tab share before disclosure (stale %s)",
  async (stale) => {
    const resolveDriver = vi.fn();
    const signal = new AbortController().signal;
    const authorizeShared = vi.fn(async () => guard);
    const share = createCuaBrowserSurface(
      async (authorize) => {
        expect(authorizeShared).toHaveBeenCalledOnce();
        authorize();
        return {
          targetId: "connected-window",
          tabId: stale ? "replaced-tab" : "shared-tab",
          origin,
          label: "Shared title",
        };
      },
      { targetId: "connected-window", tabId: "shared-tab", origin },
      signal,
      () => {},
    );
    const browser = createDailyBrowser({ resolveDriver, sharedChrome: () => share });
    const result = browser.call({ action: "shared_metadata" }, signal, { authorizeShared });
    if (stale) await expect(result).rejects.toThrow();
    else {
      const observation = await result;
      expect(observation.text).toContain(JSON.stringify({ origin, title: "Shared title" }));
      expect(observation.text).not.toMatch(/connected-window|shared-tab/u);
    }
    expect(resolveDriver).not.toHaveBeenCalled();
  },
);

test("ignores only the native search icon above a page during omnibox interaction", () => {
  const icon = {
    role: "Document",
    depth: 8,
    label: "搜索图标",
    actions: ["invoke"],
    frame: { x: 233, y: 89, w: 43, h: 43 },
  };
  const page = {
    role: "Document",
    depth: 7,
    label: "Fixture",
    value: url,
    frame: { x: 0, y: 152, w: 2881, h: 1647 },
  };
  const popup = { role: "Document", depth: 6, value: "chrome://omnibox-popup.top-chrome/" };
  const read = (extra: Record<string, unknown>, open = true, editing = false) =>
    currentDocumentUrl(
      {
        window_title: "Fixture - Google Chrome",
        elements: [{ ...icon, ...extra }, page, ...(open ? [popup] : [])],
      },
      editing,
    );
  expect(read({}, false, true)).toBe(url);
  expect(read({})).toBe(url);
  expect(read({}, false)).toBeUndefined();
  for (const extra of [
    { in_web_content: true },
    { label: "Unknown" },
    { value: url },
    { actions: ["text"] },
    { frame: { ...icon.frame, y: 151 } },
  ])
    expect(read(extra)).toBeUndefined();
});
