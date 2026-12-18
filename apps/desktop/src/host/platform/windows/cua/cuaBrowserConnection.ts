import { randomUUID } from "node:crypto";
import type { ChromeTabCommand, ChromeTabStatus } from "@shared/computer/chromeTab.ts";
import type { ComputerApprovalGuard, ComputerSurface } from "../../computer/browserSurface.ts";
import {
  attachChromeWindow,
  listChromeWindows,
  openCuaBrowser,
  readChromeWindow,
  readSelectedChromeTab,
  type CuaBrowserClient,
} from "./cuaBrowserClient.ts";
import { createCuaBrowserSurface } from "./cuaBrowserSurface.ts";

type WindowInfo = { pid: number; windowId: number };
type TabInfo = { tabId: string; origin: string; label: string };
type Choice<T> = T & { id: string; label: string };
type Attached = { client: CuaBrowserClient; window: WindowInfo; targetId: string };
type State =
  | { state: "idle" }
  | { state: "windows"; choices: Choice<WindowInfo>[] }
  | ({ state: "tabs"; choices: Choice<TabInfo>[] } & Attached)
  | ({ state: "connected"; tab: TabInfo } & Attached);

type Lease = {
  abort: AbortController;
  queue: Promise<void>;
  client?: CuaBrowserClient;
  state: State;
  expires?: ReturnType<typeof setTimeout>;
};

const selectionTimeout = 120_000;
const changed = () => new Error("Chrome 标签页连接已失效，请重新选择。");

function lease(): Lease {
  return { abort: new AbortController(), queue: Promise.resolve(), state: { state: "idle" } };
}

function choices<T extends { label: string }>(entries: T[]): Choice<T>[] {
  return entries.map((entry) => ({ ...entry, id: randomUUID() }));
}

function tabChoices(entries: TabInfo[]): Choice<TabInfo>[] {
  const labels = entries.map(
    ({ origin, label }) => `${origin} · ${label === origin ? "标签页" : label}`,
  );
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const next = new Map<string, number>();
  return choices(
    entries.map((entry, index) => {
      const label = labels[index];
      const number = (next.get(label) ?? 0) + 1;
      next.set(label, number);
      return { ...entry, label: counts.get(label)! > 1 ? `${label} · ${number}` : label };
    }),
  );
}

function visible(state: State): ChromeTabStatus {
  if (state.state === "windows" || state.state === "tabs") {
    return {
      state: state.state,
      choices: state.choices.map(({ id, label }, index) => ({
        id,
        label: state.state === "windows" ? `窗口 ${index + 1} · ${label}` : label,
      })),
    };
  }
  return state.state === "connected"
    ? { state: "connected", origin: state.tab.origin }
    : { state: "idle" };
}

export function createCuaBrowserConnection(
  enabled: () => boolean,
  prepare: (signal: AbortSignal) => Promise<string>,
  supported: () => boolean = () => process.platform === "win32",
) {
  let active = lease();

  function disconnect() {
    const previous = active;
    active = lease();
    clearTimeout(previous.expires);
    previous.abort.abort();
    previous.client?.close();
    previous.client = undefined;
    previous.state = { state: "idle" };
  }

  function check(owner: Lease) {
    if (owner !== active) throw changed();
    if (!enabled() || !supported()) {
      disconnect();
      throw changed();
    }
  }

  function enqueue<T>(owner: Lease, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const next = owner.queue.then(async () => {
      check(owner);
      const result = await work(owner.abort.signal);
      check(owner);
      return result;
    });
    owner.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async function open(owner: Lease, mode: "discovery" | "existing", signal: AbortSignal) {
    const driver = await prepare(signal);
    check(owner);
    const client = await openCuaBrowser(driver, mode, signal);
    try {
      check(owner);
      owner.client = client;
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  async function revalidate(
    owner: Lease,
    attached: Attached,
    tab: TabInfo,
    signal: AbortSignal,
    assertAuthorized?: ComputerApprovalGuard,
  ) {
    const selected = await readSelectedChromeTab(
      attached.client,
      attached.window,
      { targetId: attached.targetId, tabId: tab.tabId, origin: tab.origin },
      signal,
      () => {
        check(owner);
        assertAuthorized?.();
      },
    );
    check(owner);
    return selected;
  }

  function unavailableStatus(): ChromeTabStatus | undefined {
    if (!supported()) return { state: "unsupported" };
    if (!enabled()) return { state: "disabled" };
  }

  async function manage(input: ChromeTabCommand): Promise<ChromeTabStatus> {
    const unavailable = unavailableStatus();
    if (unavailable) {
      disconnect();
      return unavailable;
    }
    if (input.action === "disconnect") {
      disconnect();
      return { state: "idle" };
    }
    if (input.action === "discover") disconnect();
    const owner = active;
    if (input.action === "status") return visible(owner.state);
    try {
      return await enqueue(owner, async (signal) => {
        const state = owner.state;
        switch (input.action) {
          case "refresh":
            if (state.state === "connected") {
              await revalidate(owner, state, state.tab, signal);
            } else if (state.state === "tabs" && state.choices.length === 0) {
              const next = await readChromeWindow(state.client, state.window, signal);
              check(owner);
              owner.state = { ...state, targetId: next.targetId, choices: tabChoices(next.tabs) };
            }
            break;
          case "discover": {
            const client = await open(owner, "discovery", signal);
            try {
              const windows = await listChromeWindows(client, signal);
              check(owner);
              owner.state = { state: "windows", choices: choices(windows) };
            } finally {
              client.close();
              if (owner.client === client) owner.client = undefined;
            }
            break;
          }
          case "attach": {
            if (state.state !== "windows") throw changed();
            const window = state.choices.find(({ id }) => id === input.id);
            if (!window) throw changed();
            const client = await open(owner, "existing", signal);
            const attached = await attachChromeWindow(client, window, signal);
            check(owner);
            owner.state = {
              state: "tabs",
              client,
              window: { pid: window.pid, windowId: window.windowId },
              targetId: attached.targetId,
              choices: tabChoices(attached.tabs),
            };
            owner.expires = setTimeout(() => {
              if (owner === active && owner.state.state === "tabs") disconnect();
            }, selectionTimeout);
            owner.expires.unref();
            break;
          }
          case "share": {
            if (state.state !== "tabs" || input.localReadConsent !== true) throw changed();
            const candidate = state.choices.find(({ id }) => id === input.id);
            if (!candidate) throw changed();
            const tab = await revalidate(owner, state, candidate, signal);
            clearTimeout(owner.expires);
            owner.state = {
              state: "connected",
              client: state.client,
              window: state.window,
              targetId: state.targetId,
              tab,
            };
            break;
          }
        }
        return visible(owner.state);
      });
    } catch (error) {
      if (owner === active) disconnect();
      if (input.action === "refresh") return unavailableStatus() ?? { state: "idle" };
      throw error;
    }
  }

  function current(signal: AbortSignal): ComputerSurface | undefined {
    if (unavailableStatus()) {
      disconnect();
      return;
    }
    const owner = active;
    const state = owner.state;
    if (signal.aborted || state.state !== "connected") return;
    const attached: Attached = state;
    const { targetId, tab } = state;
    async function readTab(assertAuthorized: ComputerApprovalGuard) {
      let authorityFailed = false;
      function authorizeRead() {
        try {
          if (owner.state !== state) throw changed();
          assertAuthorized();
        } catch (error) {
          // Only a failed browser check should invalidate the settings-owned share.
          authorityFailed = true;
          throw error;
        }
      }
      try {
        return await enqueue(owner, async (connectionSignal) => {
          authorizeRead();
          const selected = await revalidate(owner, attached, tab, connectionSignal, authorizeRead);
          return { targetId, ...selected };
        });
      } catch (error) {
        if (active === owner && !authorityFailed) {
          // A window lookup can fail before it reaches the pre-read check.
          // If the task expired while it was waiting, keep the settings lease.
          authorizeRead();
          disconnect();
        }
        throw error;
      }
    }
    return createCuaBrowserSurface(
      readTab,
      { targetId, tabId: tab.tabId, origin: tab.origin },
      signal,
      () => check(owner),
      () => {
        if (active === owner) disconnect();
      },
    );
  }

  return { manage, disconnect, current };
}
