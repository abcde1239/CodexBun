import { setTimeout as delay } from "node:timers/promises";
import {
  readChromePageIdentity,
  type ChromePageIdentity,
} from "../../../platform/windows/browser/chromePageIdentity.ts";
import {
  dailyChromeList,
  dailyChromeReadbackSnapshot,
  dailyChromeSnapshot,
  type DailyChromeClient,
} from "../../../platform/windows/cua/cuaBrowserClient.ts";
import { classifyChromeProcesses } from "../../../platform/windows/browser/cuaChromeInstall.ts";
import {
  dailyChromeAddressBar,
  dailyChromeProfileSignIn,
  type ChromeProfileSignIn,
} from "../../../platform/windows/browser/cuaChromeLaunch.ts";
import type { ComputerApprovalGuard } from "../../../platform/computer/browserSurface.ts";
import { verifyNativeWindow } from "../../../platform/windows/nativeWindowIdentity.ts";
import { stopped } from "../errors.ts";
import { positive, row, type DailyWindowId } from "./protocol.ts";

type Row = Record<string, unknown>;
type Visibility = "on_screen" | "minimized" | "off_screen" | "unknown";
export type Window = DailyWindowId & { title: string; visibility: Visibility };
type DiscoveredWindow = DailyWindowId & {
  visibility: Visibility;
  chrome_profile_sign_in: ChromeProfileSignIn;
};
const profilePreference: Record<ChromeProfileSignIn, number> = {
  signed_in: 0,
  unknown: 1,
  signed_out: 2,
};

const text = (value: unknown) => (typeof value === "string" ? value : "");
export const key = ({ pid, window_id }: DailyWindowId) => `${pid}:${window_id}`;
export const ids = ({ pid, window_id }: DailyWindowId) => ({ pid, window_id });

function windowRows(value: Row): Window[] {
  if (
    value.status === "refused" ||
    value.refusal ||
    !Array.isArray(value.windows) ||
    value.windows.length > 64
  )
    throw stopped();
  const keys = new Set<string>();
  return value.windows.map((entry) => {
    const { pid, window_id, title, minimized, is_on_screen } = row(entry);
    if (!positive(pid) || pid > 0xffffffff || !positive(window_id)) throw stopped();
    const visibility =
      minimized === true
        ? "minimized"
        : is_on_screen === false
          ? "off_screen"
          : minimized === false && is_on_screen === true
            ? "on_screen"
            : "unknown";
    const window = { pid, window_id, title: text(title).trim(), visibility } as const;
    if (keys.has(key(window))) throw stopped();
    keys.add(key(window));
    return window;
  });
}

export function addressBar(window: Window, state: Row) {
  return dailyChromeAddressBar({ anchor: ids(window), title: window.title }, state);
}

export async function checkedWindows(
  client: DailyChromeClient,
  signal: AbortSignal,
  guard: ComputerApprovalGuard,
) {
  guard();
  const windows = windowRows(await client.call("list_windows", dailyChromeList, undefined, signal));
  guard();
  const pids = [...new Set(windows.map(({ pid }) => pid))];
  const kinds = await classifyChromeProcesses(pids, signal);
  guard();
  return windows.filter(({ pid }) => kinds.get(pid) === "daily");
}

/** Treat the driver's list as visibility evidence and Win32 as the identity source. */
export async function chromeInstance(window: Window, guard: ComputerApprovalGuard) {
  guard();
  const identity = await verifyNativeWindow(window.pid, window.window_id);
  guard();
  if (
    identity?.windowClass === "Chrome_WidgetWin_1" &&
    identity.label.toLowerCase() === "chrome.exe"
  )
    return identity.instance;
}

export async function visibleChromeInstance(window: Window, guard: ComputerApprovalGuard) {
  if (window.visibility === "on_screen") return chromeInstance(window, guard);
}

export type WindowPageIdentity = ChromePageIdentity & DailyWindowId;

export async function pageIdentity(
  window: Window,
  guard: ComputerApprovalGuard,
  signal: AbortSignal,
  retryDocument = false,
) {
  guard();
  const owner = ids(window);
  const identity = await readChromePageIdentity(owner.window_id, signal);
  guard();
  if (!identity) return;
  if (!retryDocument || identity.document) return { ...identity, ...owner };
  await delay(120, undefined, { signal });
  guard();
  const next = await readChromePageIdentity(owner.window_id, signal);
  guard();
  if (next?.tab === identity.tab && next.contentHost === identity.contentHost)
    return { ...next, ...owner };
}

/** A projected read proves the shell only when its underlying walk covered the window. */
export function projectedChromeShell(window: Window, state: Row) {
  if (
    state.elements_complete !== true ||
    state.truncated !== false ||
    !Array.isArray(state.elements)
  )
    return;
  let priorIndex = -1;
  let documentDepth: number | undefined;
  const shell: Row[] = [];
  const tabs: Row[] = [];
  for (const item of state.elements) {
    const element = row(item);
    const { depth, element_index: index } = element;
    if (
      typeof index !== "number" ||
      !Number.isSafeInteger(index) ||
      index <= priorIndex ||
      typeof depth !== "number" ||
      !Number.isSafeInteger(depth) ||
      depth < 0
    )
      return;
    priorIndex = index;
    if (documentDepth !== undefined && depth <= documentDepth) documentDepth = undefined;
    const kind = text(element.role).toLowerCase();
    if (documentDepth !== undefined || element.in_web_content === true) {
      if (kind === "document" && documentDepth === undefined) documentDepth = depth;
      continue;
    }
    if (kind === "document") documentDepth = depth;
    else if (kind === "tabitem") tabs.push(element);
    shell.push(element);
  }
  const address = addressBar(window, { ...state, elements: shell });
  if (!address) return;
  // Selection counts apply only to this snapshot. UIA tokens cannot identify
  // the same tab across reads and do not leave the snapshot parser.
  return {
    address,
    selectedTab:
      tabs.every((tab) => typeof tab.selected === "boolean") &&
      tabs.filter((tab) => tab.selected === true).length === 1
        ? tabs.findIndex((tab) => tab.selected === true)
        : undefined,
  };
}

/** Read shell and root candidates only. This snapshot cannot mint a write target. */
export async function readbackWindow(
  client: DailyChromeClient,
  window: Window,
  guard: ComputerApprovalGuard,
  signal?: AbortSignal,
) {
  guard();
  const state = await client.call(
    "get_window_state",
    { ...ids(window), ...dailyChromeReadbackSnapshot },
    undefined,
    signal,
  );
  guard();
  return state;
}

export async function rawWindow(
  client: DailyChromeClient,
  window: Window,
  guard: ComputerApprovalGuard,
) {
  guard();
  const state = await client.call("get_window_state", { ...ids(window), ...dailyChromeSnapshot });
  guard();
  return state;
}

export async function inspectWindows(
  client: DailyChromeClient,
  signal: AbortSignal,
  guard: ComputerApprovalGuard,
  requiredWindow?: DailyWindowId,
) {
  const candidates = (await checkedWindows(client, signal, guard)).filter(
    (window) => !requiredWindow || key(window) === key(requiredWindow),
  );
  // This is a bounded native lookup, never a page or profile inventory.
  if (candidates.length > 12) throw stopped();
  const verified: DiscoveredWindow[] = [];
  for (const window of candidates) {
    const state = await rawWindow(client, window, guard);
    if (addressBar(window, state)) {
      verified.push({
        ...ids(window),
        visibility: window.visibility,
        chrome_profile_sign_in: dailyChromeProfileSignIn(window, state),
      });
    } else if (state.truncated === true || state.elements_complete === false) {
      const instance = await visibleChromeInstance(window, guard);
      if (!instance) continue;
      const projected = await readbackWindow(client, window, guard);
      if (
        projectedChromeShell(window, projected) &&
        (await visibleChromeInstance(window, guard)) === instance
      ) {
        verified.push({
          ...ids(window),
          visibility: window.visibility,
          chrome_profile_sign_in: "unknown",
        });
      }
    }
  }
  verified.sort(
    (a, b) =>
      profilePreference[a.chrome_profile_sign_in] - profilePreference[b.chrome_profile_sign_in],
  );
  return { windows: verified, unverified: candidates.length - verified.length };
}
