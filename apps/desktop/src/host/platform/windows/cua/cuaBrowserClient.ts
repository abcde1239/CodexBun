import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import { commandEnvironment } from "../../process/commandEnvironment.ts";
import { findSystemChrome } from "../browser/cuaChromeInstall.ts";
import {
  parseNativeRpcReply,
  parseNativeToolReply,
  provesKeyNotSubmitted,
  type NativeRpcReply,
} from "./nativeReply.ts";

export type CuaBrowserClient = {
  call: (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    onDispatch?: () => void,
  ) => Promise<Record<string, unknown>>;
  close: () => void;
};

type SharedBrowserMode = "discovery" | "existing";
type DailyBrowserMode = "daily-launch" | "daily-navigation";
type BrowserMode = SharedBrowserMode | DailyBrowserMode;

export type DailyChromeClient = {
  call: (
    name: string,
    args: Record<string, unknown>,
    onDispatch?: () => void,
    callSignal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
};

export const dailyChromeSnapshot = Object.freeze({
  include_screenshot: false,
  include_accessibility_tree: true,
  tree_format: "elements",
  max_elements: 420,
  max_depth: 25,
  timeout_ms: 3_500,
});
// Windows query projection matches UIA roles and labels, keeps ancestors, and
// only charges matching rows to max_elements. It still reports walk completeness.
export const dailyChromeReadbackSnapshot = Object.freeze({
  ...dailyChromeSnapshot,
  max_elements: 128,
  timeout_ms: 1_500,
  query:
    "Document|TabItem|address and search bar|search or enter|地址和搜索栏|地址栏|网址和搜索栏|網址列|搜尋或輸入網址|搜索或输入网址|Incognito|Guest|无痕|無痕|訪客|访客|chrome profiles|using chrome|choose a profile|select a profile|pick a profile|谁在使用|谁正在使用|个人资料|个人档案|個人資料|設定檔",
});
export const dailyChromeList = Object.freeze({ app: "Chrome", on_screen_only: false });
export const dailyChromeElementToken = /^s[0-9a-f]{8}:\d{1,8}$/u;
type DriverProcess = ChildProcessByStdio<Writable, Readable, null>;
type ObjectRow = Record<string, unknown>;
type ChromeWindow = { pid: number; windowId: number };
type ChromeTab = { tabId: string; origin: string; label: string };
type ChromeBinding = { targetId: string; tabs: ChromeTab[] };
type Pending = { id: number; pass(row: NativeRpcReply): void; fail(error: Error): void };

const protocolVersion = "2025-06-18";
const frameLimit = 1024 * 1024;
const requestTimeout = 8_000;
const prepareTimeout = 60_000;
const shutdownTimeout = 1_500;
const unexpectedReply = () => new Error("Chrome 驱动返回了无法验证的响应。");
const unavailable = () => new Error("Chrome 驱动连接已关闭或不可用。");
const changedWindow = () => new Error("无法确认所选 Chrome 窗口。");
const noConsent = () => new Error("未获得 Chrome 的连接许可。");
const unknownDelivery = () =>
  new Error("无法核实 Chrome 操作是否已派发。请重新观察，不要重试输入。");

function object(value: unknown): ObjectRow {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ObjectRow) : {};
}

function conflictsWithRefusal(data: ObjectRow) {
  return (
    data.ok === true ||
    data.success === true ||
    data.verified === true ||
    data.dispatched === true ||
    data.effect === "confirmed" ||
    (Object.hasOwn(data, "committed") && data.committed !== "not_committed") ||
    (Object.hasOwn(data, "delivered_chars") && data.delivered_chars !== 0)
  );
}

// Cua 0.84 reports a missing Chrome key route without generic dispatch fields.
// Only normalize this exact structured failure for daily navigation's Return key.
function chromeKeyRefusal(data: ObjectRow, result: ObjectRow, delivery: unknown) {
  if (
    delivery === "background" &&
    result.isError === true &&
    data.code === "background_unavailable" &&
    data.effect === "refused" &&
    data.event_kind === "keystroke" &&
    data.target_class === "Chrome_WidgetWin_1" &&
    object(data.escalation).recommended === "foreground" &&
    Object.keys(result).every((key) => ["isError", "content", "structuredContent"].includes(key)) &&
    Object.keys(data).every((key) =>
      [
        "code",
        "effect",
        "event_kind",
        "target_class",
        "escalation",
        "hint",
        "suggestion",
        "next_call",
      ].includes(key),
    )
  ) {
    return { ...data, dispatched: false };
  }
  return data;
}

function structured(
  raw: NativeRpcReply,
  name: string,
  mode: BrowserMode,
  delivery: unknown,
): ObjectRow {
  const result = raw.result;
  if (!result || raw.error) throw unexpectedReply();
  const parsed = parseNativeToolReply(raw);
  const value =
    !Object.hasOwn(result, "structuredContent") && parsed.content.length !== 1
      ? undefined
      : parsed.value;
  const read =
    name === "list_windows" || name === "get_window_state" || name === "get_browser_state";
  const data = object(value);
  if (read) {
    // Settings may negotiate consent, but a refusal supplies no browser evidence.
    if (
      mode === "existing" &&
      name === "get_browser_state" &&
      data.status === "refused" &&
      object(data.refusal).code === "browser_consent_required"
    )
      return { status: "refused", refusal: { code: "browser_consent_required" } };
    if (parsed.failed) throw unavailable();
    if (name === "list_windows" && Array.isArray(value)) return { windows: value };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unexpectedReply();
  if (parsed.failed) {
    if (mode === "daily-navigation" && name === "press_key") {
      const refusal = chromeKeyRefusal(data, result, delivery);
      if (
        parsed.structuredContent !== data ||
        (delivery !== "background" && delivery !== "foreground") ||
        !provesKeyNotSubmitted(refusal, delivery, result)
      )
        throw unknownDelivery();
      return refusal;
    }
    if (data.status === "refused") {
      // Keep an ordinary refusal intact. Conflicting evidence never authorizes retrying input.
      if (conflictsWithRefusal(result) || conflictsWithRefusal(data)) throw unknownDelivery();
      return data;
    }
    throw unavailable();
  }
  return data;
}

function matchesSnapshotPlan(args: ObjectRow, plan: ObjectRow) {
  return (
    Object.keys(args).length === 2 + Object.keys(plan).length &&
    Object.entries(plan).every(([key, value]) => args[key] === value)
  );
}

function allowedDailyCall(name: string, args: ObjectRow) {
  const fields = Object.keys(args);
  if (name === "list_windows")
    return fields.length === 2 && args.app === dailyChromeList.app && args.on_screen_only === false;
  // The path comes from the verified system install, not from the caller.
  if (name === "launch_app") return fields.length === 0;
  if (!validAnchor(args.pid, args.window_id)) return false;
  if (name === "get_window_state")
    return (
      matchesSnapshotPlan(args, dailyChromeSnapshot) ||
      matchesSnapshotPlan(args, dailyChromeReadbackSnapshot)
    );
  return (
    name === "click" &&
    args.delivery_mode === "background" &&
    typeof args.element_token === "string" &&
    dailyChromeElementToken.test(args.element_token) &&
    (!Object.hasOwn(args, "ui_tree_revision") || positiveInteger(args.ui_tree_revision)) &&
    fields.every((key) =>
      ["pid", "window_id", "delivery_mode", "element_token", "ui_tree_revision"].includes(key),
    )
  );
}

function allowedDailyNavigation(name: string, args: ObjectRow) {
  if (name === "list_windows" || name === "get_window_state") return allowedDailyCall(name, args);
  const { pid, window_id, element_token, ui_tree_revision, delivery_mode } = args;
  if (
    !validAnchor(pid, window_id) ||
    typeof element_token !== "string" ||
    !dailyChromeElementToken.test(element_token) ||
    (delivery_mode !== "background" && !(name === "press_key" && delivery_mode === "foreground")) ||
    (ui_tree_revision !== undefined &&
      (!Number.isSafeInteger(ui_tree_revision) || (ui_tree_revision as number) < 0))
  )
    return false;
  const fields = Object.keys(args).filter(
    (field) =>
      !["pid", "window_id", "element_token", "ui_tree_revision", "delivery_mode"].includes(field),
  );
  if (name === "click") return fields.length === 0;
  if (name === "press_key") return fields.length === 1 && args.key === "return";
  return (
    name === "set_value" &&
    fields.length === 1 &&
    typeof args.value === "string" &&
    args.value.startsWith("https://") &&
    args.value.length <= 500 &&
    !/[\s\\\p{Cc}\p{Cf}]/u.test(args.value)
  );
}

function allowedCall(mode: BrowserMode, name: string, args: ObjectRow) {
  if (mode === "daily-navigation") return allowedDailyNavigation(name, args);
  if (mode === "daily-launch") return allowedDailyCall(name, args);
  if (name === "list_windows") return args.app === "Chrome";
  if (mode === "discovery") return false;
  const anchor = validAnchor(args.pid, args.window_id);
  if (name === "get_browser_state") {
    const fields = Object.keys(args);
    return (
      args.include_screenshot === false &&
      ((anchor &&
        fields.every((key) => ["pid", "window_id", "include_screenshot"].includes(key))) ||
        (safeHandle(args.target_id) &&
          safeHandle(args.tab_id) &&
          args.snapshot_format === "semantic_v2" &&
          fields.every((key) =>
            ["target_id", "tab_id", "include_screenshot", "snapshot_format"].includes(key),
          )))
    );
  }
  return (
    name === "browser_prepare" &&
    anchor &&
    args.allow_launch === false &&
    args.delivery_mode === "background" &&
    object(args.strategy).kind === "existing_profile" &&
    Object.keys(object(args.strategy)).length === 1 &&
    Object.keys(args).every((key) =>
      ["pid", "window_id", "strategy", "allow_launch", "delivery_mode"].includes(key),
    )
  );
}

/** The caller supplies a path returned by the installed driver verifier. */
export async function openCuaBrowser(
  driver: string,
  mode: SharedBrowserMode,
  signal: AbortSignal,
): Promise<CuaBrowserClient> {
  return (await openBrowserTransport(driver, mode, signal)).client;
}

export function createDailyChromeConnections() {
  const lifetime = new AbortController();
  const connections = new Map<
    DailyBrowserMode,
    { driver: string; transport: Awaited<ReturnType<typeof openBrowserTransport>> }
  >();
  let busy = false;

  return {
    async borrow(driver: string, mode: DailyBrowserMode, signal: AbortSignal, guard: () => void) {
      const request = AbortSignal.any([lifetime.signal, signal]);
      request.throwIfAborted();
      if (busy) throw unavailable();
      guard();
      busy = true;
      try {
        let connection = connections.get(mode);
        if (connection && (connection.driver !== driver || !connection.transport.available)) {
          connection.transport.client.close();
          connections.delete(mode);
          connection = undefined;
        }
        if (!connection) {
          const transport = await openBrowserTransport(driver, mode, request);
          if (lifetime.signal.aborted) {
            transport.client.close();
            request.throwIfAborted();
          }
          connection = { driver, transport };
          connections.set(mode, connection);
        }
        const { transport } = connection;
        let scope: { signal: AbortSignal; guard: () => void } | undefined = {
          signal: request,
          guard,
        };
        const check = () => {
          if (!scope) throw unavailable();
          scope.signal.throwIfAborted();
          scope.guard();
        };
        return {
          async call(name, args, onDispatch?: () => void, callSignal?: AbortSignal) {
            if (!scope) throw unavailable();
            const signal = callSignal ? AbortSignal.any([scope.signal, callSignal]) : scope.signal;
            return transport.client.call(name, args, signal, onDispatch, () => {
              signal.throwIfAborted();
              check();
            });
          },
          release() {
            if (!scope) return;
            scope = undefined;
            busy = false;
            if (!transport.available) connections.delete(mode);
          },
        } satisfies DailyChromeClient & { release(): void };
      } catch (error) {
        busy = false;
        throw error;
      }
    },
    close() {
      lifetime.abort();
      for (const { transport } of connections.values()) transport.client.close();
      connections.clear();
    },
  };
}

async function openBrowserTransport(driver: string, mode: BrowserMode, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!isAbsolute(driver) || basename(driver).toLowerCase() !== "cua-driver.exe")
    throw unavailable();
  const switches = ["mcp", "--direct", "--text-only"];
  if (mode === "existing") switches.push("--grant", "existing-profile");
  const child = spawn(driver, switches, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    cwd: dirname(driver),
    env: {
      ...commandEnvironment(),
      CUA_DRIVER_TELEMETRY_DISABLED: "1",
      CUA_DRIVER_UPDATE_CHECK_DISABLED: "1",
    },
  });
  const connection = connectDriver(child, mode);
  try {
    await connection.initialize(signal);
    return connection;
  } catch (error) {
    connection.client.close();
    throw error;
  }
}

function connectDriver(child: DriverProcess, mode: BrowserMode) {
  const session = `codexbun-browser-${randomUUID()}`;
  let count = 0;
  let pending: Pending | undefined;
  let input: Buffer = Buffer.alloc(0);
  let initialized = false;
  let closing = false;
  let ended = false;
  let forceStop: ReturnType<typeof setTimeout> | undefined;

  function finish() {
    if (ended) return;
    ended = true;
    closing = true;
    child.stdin.end();
    pending?.fail(unavailable());
    forceStop = setTimeout(() => child.kill(), shutdownTimeout);
    forceStop.unref();
  }

  function close() {
    if (closing) return;
    closing = true;
    pending?.fail(unavailable());
    if (!initialized) {
      finish();
      return;
    }
    void request(
      "tools/call",
      { name: "end_session", arguments: { session } },
      AbortSignal.timeout(shutdownTimeout),
    ).then(finish, finish);
  }

  child.on("error", finish);
  child.on("exit", () => {
    closing = true;
    ended = true;
    if (forceStop) clearTimeout(forceStop);
    pending?.fail(unavailable());
  });
  child.stdout.on("end", finish);
  child.stdout.on("error", finish);
  child.stdin.on("error", finish);

  function receive(line: Buffer) {
    const message = object(JSON.parse(line.toString("utf8")));
    if (message.jsonrpc !== "2.0") throw unexpectedReply();
    if (!Object.hasOwn(message, "id") && typeof message.method === "string") return;
    if (
      typeof message.id !== "number" ||
      !Number.isSafeInteger(message.id) ||
      message.id < 1 ||
      message.id > count ||
      Object.hasOwn(message, "method")
    )
      throw unexpectedReply();
    const waiting = pending;
    if (message.id !== waiting?.id) return; // Late reply from an aborted request.
    try {
      const raw = parseNativeRpcReply(message, waiting.id);
      if (!raw) throw unexpectedReply();
      waiting.pass(raw);
    } catch {
      waiting.fail(unexpectedReply());
    }
  }

  child.stdout.on("data", (data: Buffer) => {
    if (ended) return;
    try {
      let offset = 0;
      while (offset < data.length) {
        const lf = data.indexOf(10, offset);
        const part = data.subarray(offset, lf === -1 ? data.length : lf);
        if (input.length + part.length > frameLimit) throw unexpectedReply();
        input = input.length > 0 ? Buffer.concat([input, part]) : part;
        if (lf === -1) return;
        receive(input);
        input = Buffer.alloc(0);
        offset = lf + 1;
      }
    } catch {
      finish();
    }
  });

  function write(value: ObjectRow) {
    const line = JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n";
    if (Buffer.byteLength(line) > frameLimit) throw unexpectedReply();
    child.stdin.write(line);
  }

  function request(
    method: string,
    params: ObjectRow,
    signal: AbortSignal,
    onDispatch?: () => void,
  ) {
    return new Promise<NativeRpcReply>((resolve, reject) => {
      signal.throwIfAborted();
      if (ended || pending) throw unavailable();
      const id = ++count;
      const settle = (complete: () => void) => {
        pending = undefined;
        signal.removeEventListener("abort", onAbort);
        complete();
      };
      const onAbort = () => settle(() => reject(unavailable()));
      pending = {
        id,
        pass: (row) => settle(() => resolve(row)),
        fail: (error) => settle(() => reject(error)),
      };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        write({ id, method, params });
        onDispatch?.();
      } catch {
        pending?.fail(unavailable());
      }
    });
  }

  const client = {
    async call(
      name: string,
      args: ObjectRow,
      signal: AbortSignal,
      onDispatch?: () => void,
      dailyGuard?: () => void,
    ) {
      signal.throwIfAborted();
      if (closing || pending || !allowedCall(mode, name, args)) throw unavailable();
      let dailyLaunch = {};
      if (mode === "daily-launch" || mode === "daily-navigation") {
        if (!dailyGuard) throw unavailable();
        dailyGuard();
        if (name === "launch_app") dailyLaunch = { path: await findSystemChrome(signal) };
        signal.throwIfAborted();
        dailyGuard();
      }
      const deadline = AbortSignal.timeout(
        name === "browser_prepare" ? prepareTimeout : requestTimeout,
      );
      const requestsPage =
        mode === "existing" && name === "get_browser_state" && safeHandle(args.tab_id);
      const query = requestsPage ? { query: `codexbun-tab-check-${randomUUID()}` } : {};
      try {
        const reply = await request(
          "tools/call",
          { name, arguments: { ...args, ...query, ...dailyLaunch, session } },
          AbortSignal.any([signal, deadline]),
          onDispatch,
        );
        if (
          requestsPage &&
          Array.isArray(reply.result?.content) &&
          reply.result.content.some((entry) => object(entry).type !== "text")
        )
          throw unexpectedReply();
        return structured(reply, name, mode, args.delivery_mode);
      } catch (error) {
        close();
        if (deadline.aborted && !signal.aborted)
          throw new Error(
            name === "browser_prepare" ? "等待 Chrome 连接确认超时。" : "Chrome 驱动响应超时。",
          );
        if (error instanceof SyntaxError) throw unexpectedReply();
        throw error;
      }
    },
    close,
  };

  return {
    client,
    get available() {
      return !closing;
    },
    async initialize(signal: AbortSignal) {
      const hello = await request(
        "initialize",
        { protocolVersion, capabilities: {}, clientInfo: { name: "CodexBun", version: "1" } },
        AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
      );
      if (
        hello.result?.protocolVersion !== protocolVersion ||
        object(hello.result.serverInfo).name !== "cua-driver"
      )
        throw unexpectedReply();
      write({ method: "notifications/initialized" });
      initialized = true;
    },
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validAnchor(pid: unknown, windowId: unknown) {
  return positiveInteger(pid) && pid <= 0xffffffff && positiveInteger(windowId);
}

function displayLabel(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  const safe = value
    .slice(0, 2048)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\b(?:[\w+.-]+:\/\/|www\.)\S+/giu, " ")
    .replace(/(?:^|\s)\/\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, " ")
    .replace(/\b(?:authorization|access[_ -]?token|password|cookie)\s*[:=].*$/iu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 160)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return safe || fallback;
}

export async function listChromeWindows(
  client: CuaBrowserClient,
  signal: AbortSignal,
): Promise<Array<ChromeWindow & { label: string }>> {
  const result = await client.call(
    "list_windows",
    { app: "Chrome", on_screen_only: false },
    signal,
  );
  if (!Array.isArray(result.windows) || result.windows.length > 256) throw unexpectedReply();
  const identities = new Set<string>();
  return result.windows.flatMap((entry) => {
    const { pid, window_id, title } = object(entry);
    if (!positiveInteger(pid) || !positiveInteger(window_id) || !validAnchor(pid, window_id))
      return [];
    const id = `${pid}:${window_id}`;
    if (identities.has(id)) throw changedWindow();
    identities.add(id);
    return [{ pid, windowId: window_id, label: displayLabel(title, "Chrome") }];
  });
}

async function verifyChromeWindow(
  client: CuaBrowserClient,
  window: ChromeWindow,
  signal: AbortSignal,
) {
  if (
    !validAnchor(window.pid, window.windowId) ||
    !(await listChromeWindows(client, signal)).some(
      ({ pid, windowId }) => pid === window.pid && windowId === window.windowId,
    )
  )
    throw changedWindow();
}

const anchor = ({ pid, windowId }: ChromeWindow) => ({ pid, window_id: windowId });
const browserState = (client: CuaBrowserClient, window: ChromeWindow, signal: AbortSignal) =>
  client.call("get_browser_state", { ...anchor(window), include_screenshot: false }, signal);
const safeHandle = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9-]{1,128}$/i.test(value);

function projectBinding(result: ObjectRow, window: ChromeWindow): ChromeBinding {
  if (
    result.status !== "ok" ||
    result.mode !== "bind" ||
    result.binding_quality !== "exact" ||
    result.binding_route !== "native_cdp_window" ||
    result.endpoint_access_class !== "existing_profile_approved" ||
    (Object.hasOwn(result, "pid") && result.pid !== window.pid) ||
    (Object.hasOwn(result, "window_id") && result.window_id !== window.windowId) ||
    ["image", "screenshot", "content_refs", "snapshot", "tree_markdown"].some((key) =>
      Object.hasOwn(result, key),
    ) ||
    !safeHandle(result.target_id) ||
    !Array.isArray(result.tabs) ||
    result.tabs.length > 512
  )
    throw changedWindow();
  const ids = new Set<string>();
  const tabs = result.tabs.flatMap((entry): ChromeTab[] => {
    const { tab_id, url, title } = object(entry);
    if (!safeHandle(tab_id) || ids.has(tab_id)) throw changedWindow();
    ids.add(tab_id);
    if (typeof url !== "string" || url.length > 8192) return [];
    try {
      const page = new URL(url);
      if (
        !(page.protocol === "http:" || page.protocol === "https:") ||
        page.username ||
        page.password
      )
        return [];
      return [{ tabId: tab_id, origin: page.origin, label: displayLabel(title, page.origin) }];
    } catch {
      return [];
    }
  });
  return { targetId: result.target_id, tabs };
}

/** Refresh window metadata without negotiating consent or reading the page. */
export async function readChromeWindow(
  client: CuaBrowserClient,
  window: ChromeWindow,
  signal: AbortSignal,
): Promise<ChromeBinding> {
  await verifyChromeWindow(client, window, signal);
  return projectBinding(await browserState(client, window, signal), window);
}

/** Verify the originally minted IDs against one approved, screenshot-free local snapshot. */
export async function readSelectedChromeTab(
  client: CuaBrowserClient,
  window: ChromeWindow,
  binding: { targetId: string; tabId: string; origin: string },
  signal: AbortSignal,
  assertAuthorized?: () => void,
): Promise<ChromeTab> {
  const { targetId, tabId, origin } = binding;
  if (!safeHandle(targetId) || !safeHandle(tabId)) throw changedWindow();
  await verifyChromeWindow(client, window, signal);
  signal.throwIfAborted();
  assertAuthorized?.();
  const found = await client.call(
    "get_browser_state",
    {
      target_id: targetId,
      tab_id: tabId,
      include_screenshot: false,
      snapshot_format: "semantic_v2",
    },
    signal,
  );
  signal.throwIfAborted();
  assertAuthorized?.();
  const page = object(found.page);
  const address =
    typeof page.url === "string" && page.url.length <= 8192 ? URL.parse(page.url) : null;
  if (
    found.status !== "ok" ||
    found.mode !== "snapshot" ||
    found.target_id !== targetId ||
    found.tab_id !== tabId ||
    object(found.snapshot).format !== "semantic_v2" ||
    (Object.hasOwn(found, "pid") && found.pid !== window.pid) ||
    (Object.hasOwn(found, "window_id") && found.window_id !== window.windowId) ||
    ["image", "screenshot", "image_data", "screenshot_data", "screenshots", "images", "tabs"].some(
      (field) => Object.hasOwn(found, field),
    ) ||
    !address ||
    (address.protocol !== "http:" && address.protocol !== "https:") ||
    address.username ||
    address.password ||
    address.origin !== origin ||
    typeof page.title !== "string"
  )
    throw changedWindow();
  return { tabId, origin, label: displayLabel(page.title, origin) };
}

/** Entry point for the explicit settings confirmation. Never call from a task or on startup. */
export async function attachChromeWindow(
  client: CuaBrowserClient,
  window: ChromeWindow,
  signal: AbortSignal,
): Promise<ChromeBinding> {
  try {
    await verifyChromeWindow(client, window, signal);
    const state = await browserState(client, window, signal);
    if (state.status === "ok") return projectBinding(state, window);
    if (state.status !== "refused" || object(state.refusal).code !== "browser_consent_required")
      throw changedWindow();
    const preparation = await client.call(
      "browser_prepare",
      {
        ...anchor(window),
        strategy: { kind: "existing_profile" },
        allow_launch: false,
        delivery_mode: "background",
      },
      signal,
    );
    if (preparation.status === "refused") throw noConsent();
    if (preparation.status !== "ok" || preparation.prepared !== true) throw unexpectedReply();
    if (
      preparation.action !== "attached_existing_profile" ||
      preparation.prepared_pid !== window.pid ||
      object(preparation.attachment).kind !== "existing_profile" ||
      object(preparation.endpoint_ownership).owner_pid !== window.pid ||
      object(preparation.endpoint_ownership).listener_pid !== window.pid
    )
      throw changedWindow();
    return await readChromeWindow(client, window, signal);
  } catch (error) {
    client.close();
    throw error;
  }
}
