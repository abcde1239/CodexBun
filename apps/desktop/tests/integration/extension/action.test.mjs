import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vite-plus/test";

const extension = new URL("../../../../chromium-extension/", import.meta.url);
const worker = await readFile(new URL("worker.mjs", extension), "utf8");
const english = JSON.parse(await readFile(new URL("_locales/en/messages.json", extension), "utf8"));
const chinese = JSON.parse(
  await readFile(new URL("_locales/zh_CN/messages.json", extension), "utf8"),
);
const tab = {
  id: 3,
  groupId: -1,
  windowId: 1,
  title: "Local private title",
  status: "complete",
  url: "https://example.test/private?token=secret#x",
};
const other = {
  id: 4,
  groupId: -1,
  windowId: 2,
  title: "Other title",
  status: "complete",
  url: "https://other.test/page",
};

function listener() {
  let callback;
  return { addListener: (fn) => (callback = fn), emit: (...values) => callback?.(...values) };
}

function fixture(locale = english, { desktopOnline = true, debugging = false } = {}) {
  const toolbar = new Map();
  const toolbarState = (id) => {
    if (!toolbar.has(id))
      toolbar.set(id, { badge: "", title: locale.shareTitle.message, color: "" });
    return toolbar.get(id);
  };
  const connect = listener(),
    activated = listener(),
    detached = listener(),
    attached = listener(),
    focused = listener(),
    updated = listener(),
    removed = listener(),
    replaced = listener();
  const ports = [];
  const probes = [];
  const popupUrl = "chrome-extension://id/popup.html";
  let current = tab;
  const targets = new Map([
    [tab.id, tab],
    [other.id, other],
  ]);
  const debugEvents = new Set();
  const detachedDebug = listener();
  const debuggerApi = {
    attach: vi.fn(async () => {}),
    detach: vi.fn(async () => {}),
    sendCommand: vi.fn(async () => ({})),
    onDetach: detachedDebug,
    onEvent: {
      addListener: (fn) => debugEvents.add(fn),
      removeListener: (fn) => debugEvents.delete(fn),
    },
  };
  const viewport = {
    width: 800,
    height: 600,
    scrollX: 0,
    scrollY: 0,
    ratio: 1,
    visualWidth: 800,
    visualHeight: 600,
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  };
  const getFrame = ({ args: [op, url], target }) => [
    {
      frameId: 0,
      documentId: op === "usage" ? target.documentIds[0] : `doc:${url}`,
      result: {
        ok: true,
        value:
          op === "debug_viewport" && debugging ? { ...viewport } : { url, title: "Private title" },
      },
    },
  ];
  const executeScript = vi.fn(async (args) => getFrame(args));
  const chrome = {
    i18n: {
      getMessage: (key, values) => locale[key]?.message.replace("$ORIGIN$", values[0]) ?? "",
    },
    action: {
      setBadgeBackgroundColor: async ({ color, tabId }) => {
        toolbarState(tabId).color = color;
      },
      setBadgeText: async ({ text, tabId }) => {
        toolbarState(tabId).badge = text;
      },
      setTitle: async ({ title, tabId }) => {
        toolbarState(tabId).title = title;
      },
    },
    tabs: {
      onActivated: activated,
      onDetached: detached,
      onAttached: attached,
      onRemoved: removed,
      onUpdated: updated,
      onReplaced: replaced,
      query: vi.fn(async () => [current]),
      get: vi.fn(async (id) => targets.get(id)),
      update: vi.fn(async () => {}),
      group: vi.fn(async () => 15),
      create: vi.fn(async () => ({ id: 94 })),
      captureVisibleTab: vi.fn(async () => "data:image/png;base64,AQID"),
    },
    ...(debugging && { debugger: debuggerApi }),
    windows: { onFocusChanged: focused, update: vi.fn(async () => {}) },
    scripting: { executeScript },
    runtime: {
      id: "id",
      getURL: () => popupUrl,
      onConnect: connect,
      connectNative: vi.fn(() => {
        const onMessage = listener();
        const onDisconnect = listener();
        const port = {
          onMessage,
          onDisconnect,
          postMessage: vi.fn(({ type }) => {
            if (type === "observe") {
              probes.push(port);
              if (desktopOnline) queueMicrotask(() => onMessage.emit({ type: "online" }));
            } else if (type === "open") ports.push(port);
          }),
          disconnect: vi.fn(onDisconnect.emit),
        };
        return port;
      }),
    },
  };
  runInNewContext(worker.replace(/^[^\n]+\n/, ""), {
    chrome,
    sharedDocument: () => {},
    URL,
    crypto,
    btoa,
    fetch,
    Uint8Array,
    createImageBitmap: async () => ({ width: 800, height: 600, close() {} }),
    OffscreenCanvas: class {
      constructor(width, height) {
        this.width = width;
        this.height = height;
      }
      getContext() {
        return { drawImage() {} };
      }
      async convertToBlob() {
        return new Blob([Uint8Array.of(1, 2, 3)], { type: "image/png" });
      }
    },
    setTimeout,
    clearTimeout,
    performance,
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  function open(sender = { id: "id", url: popupUrl }, name = "sharing-popup") {
    const onMessage = listener(),
      onDisconnect = listener();
    const port = {
      name,
      sender,
      onMessage,
      onDisconnect,
      disconnect: vi.fn(onDisconnect.emit),
      postMessage: vi.fn(),
    };
    connect.emit(port);
    return port;
  }
  const popup = open();
  function select(target) {
    current = target;
    targets.set(target.id, target);
    activated.emit();
  }
  function move(target) {
    detached.emit(target.id, { oldWindowId: targets.get(target.id).windowId });
    targets.set(target.id, target);
    if (current.id === target.id) current = target;
    attached.emit(target.id, { newWindowId: target.windowId });
  }
  const snapshot = (port = popup) =>
    port.postMessage.mock.calls.findLast(([message]) => message.state)?.[0];
  const receipt = (id, port = popup) =>
    port.postMessage.mock.calls.findLast(
      ([message]) => message.type === "action-result" && message.id === id,
    )?.[0];
  let requestId = 0;
  async function dispatch(
    action,
    tabId = tab.id,
    debugBinding = snapshot()?.current?.debugBinding,
  ) {
    const id = ++requestId;
    popup.onMessage.emit({
      id,
      action,
      tabId,
      ...(action === "debug-on" && {
        debugBinding,
      }),
    });
    await settle();
    return id;
  }
  async function invoke(target = tab) {
    select(target);
    await settle();
    return await dispatch("share", target.id);
  }
  return {
    get state() {
      return toolbarState(current.id);
    },
    toolbarState,
    chrome,
    open,
    popup,
    select,
    move,
    dispatch,
    snapshot,
    receipt,
    updated,
    removed,
    replaced,
    ports,
    probes,
    executeScript,
    settle,
    invoke,
    getFrame,
    viewport,
    debugEvents,
  };
}

async function withTimers(run) {
  vi.useFakeTimers();
  try {
    await run();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}

test("toolbar marks a connection immediately and shares only the original origin after native ready", () =>
  withTimers(async () => {
    const ui = fixture(chinese);
    const pending = Promise.withResolvers();
    ui.executeScript.mockReturnValueOnce(pending.promise);
    await ui.invoke();
    expect(ui.state).toMatchObject({ badge: "…", title: chinese.connectingTitle.message });
    expect(ui.ports).toHaveLength(0);
    pending.resolve(ui.getFrame({ args: ["identity", tab.url] }));
    await ui.settle();
    const [port] = ui.ports;
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "open" });
    expect(ui.state.badge).toBe("…");
    port.onMessage.emit({ type: "ready" });
    await ui.settle();
    expect(ui.state).toEqual({
      badge: "共享",
      title: "正在共享 https://example.test，点击管理",
      color: "#176546",
    });
    ui.select(other);
    await ui.dispatch("stop", tab.id);
    expect(port.disconnect).toHaveBeenCalledOnce();
    expect(ui.ports).toHaveLength(1);
    expect(ui.executeScript).toHaveBeenCalledOnce();
    expect(ui.state).toMatchObject({ badge: "", title: chinese.shareTitle.message });
  }));

test("cancel, tab close, navigation, and timeout cannot be undone by late native ready", () =>
  withTimers(async () => {
    const ui = fixture();
    for (const [index, expire] of [
      () => ui.dispatch("stop"),
      () => ui.removed.emit(tab.id),
      () => ui.updated.emit(tab.id, { status: "loading" }, tab),
      () => vi.advanceTimersByTimeAsync(8000),
    ].entries()) {
      await ui.invoke();
      const port = ui.ports.at(-1);
      expect(ui.state.badge).toBe("…");
      await expire();
      port.onMessage.emit({ type: "ready" });
      await ui.settle();
      expect(port.disconnect).toHaveBeenCalledOnce();
      expect(ui.state).toMatchObject(
        index === 3
          ? { badge: "!", title: english.unavailableTitle.message }
          : { badge: "", title: english.shareTitle.message },
      );
    }
  }));

test("toolbar distinguishes loading, restricted pages, and native failures, then retries", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke({ ...tab, status: "loading" });
    expect(ui.state.title).toBe(english.loadingTitle.message);
    await ui.invoke({ ...tab, url: "chrome://extensions/" });
    expect(ui.state.title).toBe(english.unsupportedTitle.message);
    expect(ui.ports).toHaveLength(0);
    ui.executeScript.mockRejectedValueOnce(Error("restricted"));
    await ui.invoke();
    expect(ui.state.title).toBe(english.unsupportedTitle.message);
    ui.chrome.runtime.connectNative.mockImplementationOnce(() => {
      throw Error("native unavailable");
    });
    await ui.invoke();
    expect(ui.state.title).toBe(english.unavailableTitle.message);
    await ui.invoke();
    ui.ports.at(-1).onDisconnect.emit();
    await ui.settle();
    expect(ui.state.title).toBe(english.unavailableTitle.message);
    await ui.invoke();
    const port = ui.ports.at(-1);
    port.onMessage.emit({ type: "ready" });
    await ui.settle();
    expect(ui.state.title).toBe("Sharing https://example.test. Click to manage.");
    port.onDisconnect.emit();
    await ui.settle();
    // This fixture reports the desktop still online when the worker probes it again.
    expect(ui.state).toMatchObject({ badge: "", title: english.shareTitle.message });
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "online" });
    await ui.invoke();
    expect(ui.state.title).toBe(english.connectingTitle.message);
  }));

test("same-origin navigation keeps sharing; cross-origin navigation and desktop revoke clear it", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [first] = ui.ports;
    first.onMessage.emit({ type: "ready" });
    const next = { ...tab, url: "https://example.test/next" };
    ui.updated.emit(tab.id, { url: next.url }, next);
    await ui.settle();
    first.onMessage.emit({ type: "command", id: "check", op: "identity" });
    await ui.settle();
    expect(first.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: "check",
        ok: true,
        value: expect.objectContaining({ url: next.url, generation: 1 }),
      }),
    );
    expect(ui.state.title).toBe("Sharing https://example.test. Click to manage.");
    ui.updated.emit(tab.id, { url: other.url }, { ...tab, url: other.url });
    await ui.settle();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(ui.state.title).toBe(english.shareTitle.message);
    await ui.invoke();
    const second = ui.ports.at(-1);
    second.onMessage.emit({ type: "ready" });
    second.onMessage.emit({ type: "command", id: "binding", op: "identity" });
    await ui.settle();
    const { shareId } = second.postMessage.mock.lastCall[0].value;
    second.onMessage.emit({ type: "command", id: "stop", op: "revoke", shareId });
    await ui.settle();
    expect(second.postMessage).toHaveBeenLastCalledWith({
      type: "result",
      id: "stop",
      ok: true,
      value: { revoked: true },
    });
    expect(second.disconnect).not.toHaveBeenCalled();
    second.onDisconnect.emit();
    await ui.settle();
    expect(ui.state.title).toBe(english.shareTitle.message);
  }));

test.each([english, chinese])(
  "old locale catalogs keep the origin and a localized stop hint",
  (locale) =>
    withTimers(async () => {
      const oldLocale = { ...locale };
      delete oldLocale.stopOriginTitle;
      const ui = fixture(oldLocale);
      await ui.invoke();
      ui.ports[0].onMessage.emit({ type: "ready" });
      await ui.settle();
      expect(ui.state.title).toBe(`https://example.test — ${locale.stopTitle.message}`);
    }),
);

test("late document injection after cancel cannot connect or overwrite a new attempt", () =>
  withTimers(async () => {
    const ui = fixture();
    const oldInjection = Promise.withResolvers();
    ui.executeScript.mockReturnValueOnce(oldInjection.promise);
    await ui.invoke();
    await ui.dispatch("stop");
    await ui.invoke(other);
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    await ui.settle();
    oldInjection.resolve(ui.getFrame({ args: ["identity", tab.url] }));
    await ui.settle();
    expect(ui.ports).toHaveLength(1);
    expect(ui.state.title).toBe("Sharing https://other.test. Click to manage.");
  }));

test.each(["timeout", "disconnect"])(
  "pending join releases its slot on %s and ignores a late focus result",
  (reason) =>
    withTimers(async () => {
      const ui = fixture();
      await ui.invoke();
      const [relay] = ui.ports;
      relay.onMessage.emit({ type: "ready" });
      ui.select(other);
      await ui.settle();
      const focus = Promise.withResolvers();
      ui.chrome.tabs.query.mockResolvedValueOnce([other]).mockReturnValueOnce(focus.promise);
      await ui.dispatch("share", other.id);
      expect(ui.executeScript).toHaveBeenCalledTimes(2);
      if (reason === "timeout") await vi.advanceTimersByTimeAsync(8000);
      else ui.popup.onDisconnect.emit();
      const reopened = ui.open();
      await ui.settle();
      focus.resolve([other]);
      await ui.settle();
      expect(ui.snapshot(reopened).tabs.map(({ id }) => id)).toEqual([tab.id]);
      reopened.onMessage.emit({ id: 1, action: "share", tabId: other.id });
      await ui.settle();
      expect(ui.snapshot(reopened).tabs.map(({ id }) => id)).toEqual([tab.id, other.id]);
      expect(relay.disconnect).not.toHaveBeenCalled();
      expect(ui.ports).toHaveLength(1);
    }),
);

test.each(["lookup", "injection"])(
  "pending join during %s cannot keep or reopen the session when the last shared tab closes",
  (stage) =>
    withTimers(async () => {
      const ui = fixture();
      await ui.invoke();
      const [relay] = ui.ports;
      relay.onMessage.emit({ type: "ready" });
      ui.select(other);
      await ui.settle();
      const pending = Promise.withResolvers();
      const lookup = stage === "lookup";
      (lookup ? ui.chrome.tabs.query : ui.executeScript).mockReturnValueOnce(pending.promise);
      await ui.dispatch("share", other.id);
      ui.removed.emit(tab.id);
      await ui.settle();
      expect(relay.disconnect).toHaveBeenCalledOnce();
      expect(ui.snapshot().state).toBe("idle");
      pending.resolve(lookup ? [other] : ui.getFrame({ args: ["identity", other.url] }));
      await ui.settle();
      expect(ui.snapshot().state).toBe("idle");
      expect(ui.ports).toHaveLength(1);
    }),
);

test("stale resume refresh cannot replace a newer same-origin navigation", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [relay] = ui.ports;
    relay.onMessage.emit({ type: "ready" });
    await ui.invoke(other);
    await ui.dispatch("pause");
    const lookup = Promise.withResolvers();
    ui.chrome.tabs.get
      .mockResolvedValueOnce(tab)
      .mockResolvedValueOnce({ ...other, status: "loading" })
      .mockReturnValueOnce(lookup.promise);
    await ui.dispatch("resume");
    expect(ui.snapshot().state).toBe("active");
    const next = { ...other, url: "https://other.test/next" };
    ui.updated.emit(other.id, { url: next.url }, { ...next, status: "loading" });
    ui.executeScript.mockClear();
    lookup.resolve(other);
    await ui.settle();
    expect(ui.executeScript).not.toHaveBeenCalled();
    ui.updated.emit(other.id, { status: "complete" }, next);
    await ui.settle();
    expect(ui.executeScript).toHaveBeenCalledOnce();
    expect(ui.executeScript.mock.lastCall[0].args).toEqual(["identity", next.url]);
    expect(ui.snapshot().canCapture).toBe(true);
  }));

test("popup opening and refreshing are read-only; unknown sender and stale tab actions cannot share", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.settle();
    expect(ui.snapshot()).toEqual({
      state: "idle",
      desktopStatus: "online",
      current: {
        id: tab.id,
        title: tab.title,
        origin: "https://example.test",
        available: true,
        status: "unshared",
        debug: "unavailable",
      },
    });
    const bad = ui.open({ id: "id", url: "chrome-extension://id/other.html" });
    expect(bad.disconnect).toHaveBeenCalledOnce();
    bad.onMessage.emit({ action: "share", tabId: tab.id });
    await ui.dispatch("refresh");
    ui.chrome.tabs.query.mockResolvedValueOnce([other]);
    await ui.dispatch("share");
    expect(ui.ports).toHaveLength(0);
    expect(ui.executeScript).not.toHaveBeenCalled();
    await ui.settle();
    ui.select(tab);
    await ui.settle();
    ui.chrome.tabs.query.mockResolvedValueOnce([{ ...tab, url: "https://example.test/replaced" }]);
    await ui.dispatch("share");
    expect(ui.executeScript).not.toHaveBeenCalled();
    await ui.invoke();
    expect(ui.snapshot()).toMatchObject({
      state: "connecting",
      shared: { id: tab.id, origin: "https://example.test" },
    });
  }));

test("pause blocks native page reads and effects, restores the original binding, and focuses or stops across tabs", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    port.onMessage.emit({ type: "command", id: "identity-1", op: "identity" });
    await ui.settle();
    const previous = port.postMessage.mock.lastCall[0].value;
    ui.select(other);
    await ui.dispatch("focus");
    expect(ui.chrome.tabs.update).toHaveBeenCalledExactlyOnceWith(tab.id, { active: true });
    expect(ui.chrome.windows.update).toHaveBeenCalledExactlyOnceWith(tab.windowId, {
      focused: true,
    });
    await ui.dispatch("pause");
    expect(ui.snapshot()).toMatchObject({
      state: "paused",
      current: { id: other.id },
      shared: { id: tab.id },
    });
    const runs = ui.executeScript.mock.calls.length;
    for (const op of ["identity", "read", "click"]) {
      port.onMessage.emit({ type: "command", id: op, op, ...previous });
      await ui.settle();
      expect(port.postMessage).toHaveBeenLastCalledWith({
        type: "result",
        id: op,
        ok: false,
        error: "paused",
        ...(op === "identity" && { shareId: previous.shareId }),
      });
    }
    expect(ui.executeScript).toHaveBeenCalledTimes(runs);
    await ui.dispatch("resume");
    expect(ui.snapshot().state).toBe("active");
    port.onMessage.emit({ type: "command", id: "identity-2", op: "identity" });
    await ui.settle();
    expect(port.postMessage.mock.lastCall[0].value).toMatchObject({
      shareId: previous.shareId,
      generation: previous.generation + 1,
    });
    await ui.dispatch("stop", other.id);
    expect(ui.snapshot().state).toBe("active");
    await ui.dispatch("stop");
    expect(ui.snapshot().state).toBe("idle");
  }));

test("opens an ordinary background tab without making it a shared member", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    async function command(op, fields = {}) {
      port.onMessage.emit({ type: "command", id: op, op, ...fields });
      await ui.settle();
      return port.postMessage.mock.lastCall[0];
    }
    const { value: source } = await command("identity");
    const url = "https://open.example/next";
    expect(await command("open_url", { ...source, targetUrl: "chrome://settings/" })).toMatchObject(
      { ok: false, error: "unsupported" },
    );
    expect(
      await command("open_url", { ...source, documentId: "wrong", targetUrl: url }),
    ).toMatchObject({ ok: false, error: "stale_share" });
    expect(ui.chrome.tabs.create).not.toHaveBeenCalled();
    expect(await command("open_url", { ...source, targetUrl: url })).toMatchObject({
      ok: true,
      value: { dispatched: true },
    });
    expect(ui.chrome.tabs.create).toHaveBeenCalledExactlyOnceWith({
      windowId: tab.windowId,
      url,
      active: false,
    });
    expect(await command("list_tabs", { shareId: source.shareId })).toMatchObject({
      value: { tabs: [{ tabId: tab.id }] },
    });
    expect(await command("identity", { shareId: source.shareId, tabId: 94 })).toMatchObject({
      ok: false,
      error: "tab_unavailable",
    });
    await ui.dispatch("pause");
    expect(await command("open_url", { ...source, targetUrl: url })).toMatchObject({
      ok: false,
      error: "paused",
    });
    expect(ui.chrome.tabs.create).toHaveBeenCalledTimes(1);
  }));

test("shared members use one port and route only matching tab and document bindings", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    async function command(op, fields = {}) {
      port.onMessage.emit({ type: "command", id: op, op, ...fields });
      await ui.settle();
      return port.postMessage.mock.lastCall[0];
    }
    const { value: first } = await command("identity");
    ui.select(other);
    await ui.settle();
    expect(ui.snapshot().tabs.map((member) => member.id)).toEqual([tab.id]);
    await ui.dispatch("share", other.id);
    expect(ui.ports).toHaveLength(1);
    expect(ui.chrome.tabs.update).not.toHaveBeenCalled();
    expect(await command("list_tabs", { shareId: "wrong" })).toMatchObject({
      error: "stale_share",
    });
    expect(await command("identity", { tabId: other.id })).toMatchObject({ error: "stale_share" });
    expect(await command("group_status", { shareId: "wrong" })).toMatchObject({
      ok: false,
      error: "stale_share",
    });
    expect(await command("group_status", { shareId: first.shareId })).toEqual({
      type: "result",
      id: "group_status",
      ok: true,
      value: { active: true },
    });
    expect(await command("list_tabs", { shareId: first.shareId })).toMatchObject({
      ok: true,
      value: {
        tabs: [
          { tabId: tab.id, title: "Private title", origin: "https://example.test" },
          { tabId: other.id, title: "Private title", origin: "https://other.test" },
        ],
      },
    });
    const { value: second } = await command("identity", {
      shareId: first.shareId,
      tabId: other.id,
    });
    expect(second).toMatchObject({ shareId: first.shareId, tabId: other.id, generation: 0 });
    const runs = ui.executeScript.mock.calls.length;
    expect(await command("read", { ...first, tabId: other.id })).toMatchObject({
      error: "stale_share",
    });
    expect(ui.executeScript).toHaveBeenCalledTimes(runs);
    expect(await command("read", second)).toMatchObject({ ok: true });
    expect(ui.executeScript.mock.lastCall[0].target).toEqual({
      tabId: other.id,
      documentIds: [second.documentId],
    });

    await ui.dispatch("pause");
    expect(await command("read", second)).toMatchObject({ error: "paused" });
    expect(await command("group_status", { shareId: first.shareId })).toMatchObject({
      ok: false,
      error: "paused",
    });
    expect(await command("list_tabs", { shareId: first.shareId })).toMatchObject({
      ok: false,
      error: "paused",
    });
    await ui.dispatch("resume");
    expect(await command("read", second)).toMatchObject({ error: "stale_share" });
    expect(
      (await command("identity", { shareId: first.shareId, tabId: other.id })).value.generation,
    ).toBeGreaterThan(second.generation);
    const beforeRemoval = (await command("identity", { shareId: first.shareId, tabId: other.id }))
      .value;
    await ui.dispatch("remove", other.id);
    await ui.dispatch("share", other.id);
    const rejoined = (await command("identity", { shareId: first.shareId, tabId: other.id })).value;
    expect(rejoined.generation).toBeGreaterThan(beforeRemoval.generation);
    expect(await command("read", beforeRemoval)).toMatchObject({ error: "stale_share" });
    expect(await command("read", rejoined)).toMatchObject({ ok: true });
    ui.updated.emit(tab.id, { url: other.url }, { ...tab, url: other.url });
    await ui.settle();
    expect(port.disconnect).not.toHaveBeenCalled();
    expect((await command("identity")).value).toMatchObject({
      shareId: first.shareId,
      tabId: other.id,
    });
    await ui.dispatch("remove", other.id);
    expect(port.disconnect).toHaveBeenCalledOnce();
    expect(ui.snapshot().state).toBe("idle");
  }));

test("creating a Chrome group never moves already grouped tabs or focuses a tab", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    ui.ports[0].onMessage.emit({ type: "ready" });
    const second = { ...other, windowId: tab.windowId };
    const existing = { ...other, id: 7, windowId: tab.windowId, groupId: 22 };
    await ui.invoke(second);
    await ui.invoke(existing);
    expect(ui.chrome.tabs.group).not.toHaveBeenCalled();
    await ui.dispatch("group");
    expect(ui.chrome.tabs.group).toHaveBeenCalledExactlyOnceWith({ tabIds: [tab.id, second.id] });
    expect(ui.chrome.tabs.update).not.toHaveBeenCalled();
  }));

test("native grouping skips a member moved while another member is still being checked", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    ui.ports[0].onMessage.emit({ type: "ready" });
    const neighbor = { ...other, windowId: tab.windowId };
    await ui.invoke(neighbor);
    ui.select(tab);
    await ui.settle();

    const lastCheck = Promise.withResolvers();
    ui.chrome.tabs.get.mockResolvedValueOnce(tab).mockReturnValueOnce(lastCheck.promise);
    await ui.dispatch("group");
    expect(ui.chrome.tabs.get.mock.calls.slice(-2)).toEqual([[tab.id], [neighbor.id]]);
    ui.move({ ...tab, windowId: other.windowId });
    await ui.settle();
    lastCheck.resolve(neighbor);
    await ui.settle();
    expect(ui.chrome.tabs.group).not.toHaveBeenCalled();
  }));

test("visible capture requires explicit active-member approval, is consumed once, and expires on tab changes", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    async function command(op, fields = {}) {
      port.onMessage.emit({ type: "command", id: op, op, ...fields });
      await ui.settle();
      return port.postMessage.mock.lastCall[0];
    }
    const { value: binding } = await command("identity");
    const claim = () => command("capture_screenshot", binding);
    expect(await claim()).toMatchObject({ ok: false, error: "capture_not_allowed" });
    expect(ui.chrome.tabs.captureVisibleTab).not.toHaveBeenCalled();
    await ui.dispatch("capture");
    expect(ui.chrome.tabs.captureVisibleTab).toHaveBeenCalledExactlyOnceWith(tab.windowId, {
      format: "jpeg",
      quality: 70,
    });
    expect(ui.snapshot().captureReady).toBe(true);
    expect(await claim()).toMatchObject({
      ok: true,
      value: { mimeType: "image/png", data: "AQID", width: 800, height: 600 },
    });
    expect(await claim()).toMatchObject({ ok: false, error: "capture_not_allowed" });
    await ui.dispatch("capture");
    ui.select(other);
    ui.select(tab);
    await ui.settle();
    expect(await claim()).toMatchObject({ ok: false, error: "capture_not_allowed" });

    const capture = Promise.withResolvers();
    ui.chrome.tabs.captureVisibleTab.mockReturnValueOnce(capture.promise);
    await ui.dispatch("capture");
    ui.select(other);
    ui.select(tab);
    capture.resolve("data:image/png;base64,AQID");
    await ui.settle();
    expect(await claim()).toMatchObject({ ok: false, error: "capture_not_allowed" });

    const late = Promise.withResolvers();
    ui.chrome.tabs.captureVisibleTab.mockReturnValueOnce(late.promise);
    await ui.dispatch("capture");
    await ui.dispatch("pause");
    await ui.dispatch("resume");
    late.resolve("data:image/png;base64,AQID");
    await ui.settle();
    const { value: resumed } = await command("identity");
    expect(resumed.generation).toBeGreaterThan(binding.generation);
    expect(await command("capture_screenshot", resumed)).toMatchObject({
      ok: false,
      error: "capture_not_allowed",
    });
  }));

test("a capture in flight is disabled for its tab and duplicate requests preserve its one-shot image", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    await ui.settle();
    async function command(op, fields = {}) {
      port.onMessage.emit({ type: "command", id: op, op, ...fields });
      await ui.settle();
      return port.postMessage.mock.lastCall[0];
    }
    const { value: binding } = await command("identity");
    const pending = Promise.withResolvers();
    const captureTab = ui.chrome.tabs.captureVisibleTab;
    captureTab.mockReturnValueOnce(pending.promise);
    expect(ui.snapshot().canCapture).toBe(true);
    await ui.dispatch("capture");
    expect(ui.snapshot()).toMatchObject({ canCapture: false, captureReady: false });
    await ui.dispatch("capture");
    expect(captureTab).toHaveBeenCalledOnce();
    pending.resolve("data:image/png;base64,AQID");
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ canCapture: true, captureReady: true });
    expect(await command("capture_screenshot", binding)).toMatchObject({ ok: true });
    expect(await command("capture_screenshot", binding)).toMatchObject({
      ok: false,
      error: "capture_not_allowed",
    });
  }));

test("a delayed capture does not disable another shared tab and failed capture can be retried", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    await ui.invoke(other);
    ui.select(tab);
    await ui.settle();
    const pending = Promise.withResolvers();
    const captureTab = ui.chrome.tabs.captureVisibleTab;
    captureTab.mockReturnValueOnce(pending.promise);
    await ui.dispatch("capture");
    expect(ui.snapshot().canCapture).toBe(false);
    ui.select(other);
    await ui.settle();
    expect(ui.snapshot().canCapture).toBe(true);
    captureTab.mockRejectedValueOnce(Error("browser capture failed"));
    const failed = await ui.dispatch("capture", other.id);
    expect(ui.receipt(failed)).toMatchObject({ error: "popupCaptureFailed" });
    expect(ui.snapshot()).toMatchObject({ canCapture: true, captureReady: false });
    expect(ui.snapshot()).not.toHaveProperty("error");
    await ui.dispatch("capture", other.id);
    expect(ui.snapshot()).toMatchObject({ canCapture: true, captureReady: true });
    pending.resolve("data:image/png;base64,AQID");
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ canCapture: true, captureReady: true });
    expect(ui.snapshot()).not.toHaveProperty("error");
    ui.select(tab);
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ canCapture: true, captureReady: false });
    expect(captureTab.mock.calls.map(([windowId]) => windowId)).toEqual([
      tab.windowId,
      other.windowId,
      other.windowId,
    ]);
  }));

test("moving a shared tab between windows invalidates the image and refreshes group membership", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    const neighbor = { ...other, windowId: tab.windowId };
    await ui.invoke(neighbor);
    port.onMessage.emit({ type: "command", id: "initial", op: "identity" });
    await ui.settle();
    const { shareId } = port.postMessage.mock.lastCall[0].value;
    port.onMessage.emit({
      type: "command",
      id: "neighbor",
      op: "identity",
      shareId,
      tabId: neighbor.id,
    });
    await ui.settle();
    const binding = port.postMessage.mock.lastCall[0].value;
    expect(ui.snapshot().canGroup).toBe(true);
    await ui.dispatch("capture", neighbor.id);
    expect(ui.snapshot().captureReady).toBe(true);

    const firstMove = Promise.withResolvers();
    ui.chrome.tabs.get.mockReturnValueOnce(firstMove.promise);
    ui.move(other);
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ captureReady: false, canGroup: false });
    ui.move({ ...neighbor, groupId: 22 });
    await ui.settle();
    firstMove.resolve(other);
    await ui.settle();
    expect(ui.snapshot().canGroup).toBe(false);
    port.onMessage.emit({ type: "command", id: "old-image", op: "capture_screenshot", ...binding });
    await ui.settle();
    expect(port.postMessage.mock.lastCall[0]).toMatchObject({
      id: "old-image",
      ok: false,
      error: "capture_not_allowed",
    });

    ui.move(other);
    ui.move(neighbor);
    await ui.settle();
    expect(ui.snapshot().canGroup).toBe(true);
    await ui.dispatch("group");
    expect(ui.chrome.tabs.group).toHaveBeenCalledExactlyOnceWith({ tabIds: [tab.id, neighbor.id] });
  }));

test("popup observes desktop presence without granting access and can recover after an exit", () =>
  withTimers(async () => {
    const ui = fixture(english, { desktopOnline: false });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "checking" });
    expect(ui.probes[0].postMessage).toHaveBeenCalledExactlyOnceWith({ type: "observe" });
    // Chrome disconnects when the registered native host is absent or unlaunchable.
    ui.probes[0].onDisconnect.emit();
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "unavailable" });
    await vi.advanceTimersByTimeAsync(24_000);
    expect(ui.probes).toHaveLength(1);
    await ui.dispatch("share");
    expect(ui.executeScript).not.toHaveBeenCalled();
    expect(ui.ports).toHaveLength(0);

    await ui.dispatch("refresh", -1);
    ui.probes[0].onMessage.emit({ type: "online" });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "checking" });
    ui.probes[1].onMessage.emit({ type: "online" });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "online" });
    expect(ui.ports).toHaveLength(0);
    expect(ui.executeScript).not.toHaveBeenCalled();
    ui.probes[1].onDisconnect.emit();
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "offline" });
    expect(ui.state.badge).toBe("");

    ui.popup.onDisconnect.emit();
    const reopened = ui.open();
    ui.probes[2].onMessage.emit({ type: "online" });
    await ui.settle();
    expect(reopened.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "idle", desktopStatus: "online" }),
    );
    expect(ui.executeScript).not.toHaveBeenCalled();
    reopened.onDisconnect.emit();
    expect(ui.probes[2].disconnect).toHaveBeenCalledOnce();
  }));

test("desktop recovery clears a disconnected share without reopening it or clearing page errors", () =>
  withTimers(async () => {
    const ui = fixture(english, { desktopOnline: false });
    ui.probes[0].onMessage.emit({ type: "online" });
    await ui.settle();
    await ui.invoke();
    const [share] = ui.ports;
    share.onMessage.emit({ type: "ready" });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "active", desktopStatus: "online" });

    share.onDisconnect.emit();
    ui.probes[1].onMessage.emit({ type: "offline" });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ desktopStatus: "offline", error: "disconnectedTitle" });
    expect(ui.snapshot()).not.toHaveProperty("shared");
    expect(ui.state.badge).toBe("");
    const documentCalls = ui.executeScript.mock.calls.length;

    await ui.dispatch("refresh", -1);
    ui.probes[2].onMessage.emit({ type: "online" });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({ state: "idle", desktopStatus: "online" });
    expect(ui.snapshot()).not.toHaveProperty("error");
    expect(ui.snapshot()).not.toHaveProperty("shared");
    expect(ui.state).toMatchObject({ badge: "", title: english.shareTitle.message });
    expect(ui.ports).toHaveLength(1);
    expect(ui.executeScript).toHaveBeenCalledTimes(documentCalls);

    await ui.invoke({ ...tab, url: "chrome://settings/" });
    expect(ui.snapshot()).toMatchObject({ state: "error", error: "unsupportedTitle" });
    await ui.dispatch("refresh", -1);
    ui.probes[3].onMessage.emit({ type: "online" });
    await ui.settle();
    expect(ui.snapshot()).toMatchObject({
      state: "error",
      desktopStatus: "online",
      error: "unsupportedTitle",
    });
    expect(ui.state.title).toBe(english.unsupportedTitle.message);
    expect(ui.ports).toHaveLength(1);
    expect(ui.executeScript).toHaveBeenCalledTimes(documentCalls);
  }));

test("tab status isolates share and usage from probes, other tabs, and late results", () =>
  withTimers(async () => {
    const ui = fixture();
    await ui.invoke();
    const [port] = ui.ports;
    port.onMessage.emit({ type: "ready" });
    await ui.invoke(other);
    const third = { ...other, id: 55, url: "https://third.test/" };
    ui.select(third);
    await ui.settle();
    const command = async (op, fields = {}) => {
      port.onMessage.emit({ type: "command", id: op, op, ...fields });
      await ui.settle();
      return port.postMessage.mock.lastCall[0];
    };
    const { value: bound } = await command("identity");
    await command("group_status", bound);
    await command("list_tabs", bound);
    const statuses = () => ui.snapshot().tabs?.map((member) => member.status);
    expect(statuses()).toEqual(["shared", "shared"]);
    expect(ui.snapshot().current.status).toBe("unshared");
    expect(ui.toolbarState(third.id).badge).toBe("");
    const usageCalls = () =>
      ui.executeScript.mock.calls.map(([x]) => x.args).filter(([op]) => op === "usage");
    expect(usageCalls()).toEqual([]);
    const deferred = Promise.withResolvers();
    ui.executeScript.mockReturnValueOnce(deferred.promise);
    await command("read", bound);
    expect(statuses()).toEqual(["using", "shared"]);
    expect(usageCalls()).toEqual([]);
    deferred.resolve(ui.getFrame({ args: ["read", tab.url] }));
    await ui.settle();
    expect(usageCalls().map((args) => args.slice(0, 3))).toEqual([
      ["usage", null, { text: english.popupTabUsing.message }],
    ]);
    expect(ui.toolbarState(tab.id).badge).toBe("•");
    await vi.advanceTimersByTimeAsync(2500);
    expect(statuses()).toEqual(["shared", "shared"]);
    expect(usageCalls().at(-1).slice(0, 3)).toEqual(["usage", null, null]);
    const late = Promise.withResolvers();
    ui.executeScript.mockReturnValueOnce(late.promise);
    await command("read", bound);
    await ui.dispatch("pause");
    late.resolve(ui.getFrame({ args: ["read", tab.url] }));
    await ui.settle();
    expect(statuses()).toEqual(["paused", "paused"]);
    expect(usageCalls()).toHaveLength(2);
    await ui.dispatch("remove", tab.id);
    expect(ui.toolbarState(tab.id).badge).toBe("");
    port.onDisconnect.emit();
    await ui.settle();
    expect(statuses()).toBeUndefined();
    expect(ui.toolbarState(other.id).badge).toBe("");
    expect(ui.snapshot().current.status).toBe("unshared");
  }));

async function sharedDebugFixture() {
  const ui = fixture(english, { debugging: true });
  await ui.invoke();
  const [port] = ui.ports;
  port.onMessage.emit({ type: "ready" });
  async function command(op, fields = {}) {
    port.onMessage.emit({ type: "command", id: op, op, ...fields });
    await ui.settle();
    return port.postMessage.mock.lastCall[0];
  }
  const { value: binding } = await command("identity");
  async function screenshot() {
    await ui.dispatch("capture");
    const reply = await command("capture_screenshot", binding);
    expect(reply.ok).toBe(true);
    expect(reply.value.viewport).toMatchObject({ width: 800, height: 600 });
    return reply.value.viewport.id;
  }
  return { ui, command, binding, screenshot };
}

test("trusted drag requires product opt-in and a fresh viewport, verifies after attaching, and detaches once", () =>
  withTimers(async () => {
    const { ui, command, binding, screenshot } = await sharedDebugFixture();
    const path = [
      { x: 10, y: 10 },
      { x: 30, y: 20 },
      { x: 40, y: 30 },
    ];
    const viewportId = await screenshot();
    expect(await command("drag", { ...binding, viewportId, path })).toMatchObject({
      error: "debugger_unavailable",
    });
    expect(ui.chrome.debugger.attach).not.toHaveBeenCalled();
    await ui.dispatch("debug-on");
    expect(ui.snapshot().current.debug).toBe("enabled");
    const attached = Promise.withResolvers();
    ui.chrome.debugger.attach.mockReturnValueOnce(attached.promise);
    await command("drag", { ...binding, viewportId, path });
    ui.viewport.scrollY = 25;
    attached.resolve();
    await ui.settle();
    expect(await command("drag", { ...binding, viewportId, path })).toMatchObject({
      error: "viewport_changed",
    });
    expect(ui.chrome.debugger.sendCommand).not.toHaveBeenCalled();
    expect(ui.chrome.debugger.detach).toHaveBeenCalledOnce();
    const second = await screenshot();
    expect(await command("drag", { ...binding, viewportId: second, path })).toMatchObject({
      ok: true,
      value: { dispatched: true },
    });
    expect(
      ui.chrome.debugger.sendCommand.mock.calls.map(([, method, params]) => [
        method,
        params.type,
        params.x,
        params.buttons,
      ]),
    ).toEqual([
      ["Input.dispatchMouseEvent", "mouseMoved", 10, 0],
      ["Input.dispatchMouseEvent", "mousePressed", 10, 1],
      ["Input.dispatchMouseEvent", "mouseMoved", 30, 1],
      ["Input.dispatchMouseEvent", "mouseMoved", 40, 1],
      ["Input.dispatchMouseEvent", "mouseReleased", 40, 0],
    ]);
    expect(ui.snapshot().current.debug).toBe("enabled");
    expect(await command("drag", { ...binding, viewportId: second, path })).toMatchObject({
      error: "viewport_changed",
    });
  }));

test("Chrome cancellation stops an in-flight action without replay or reattachment", () =>
  withTimers(async () => {
    const { ui, command, binding, screenshot } = await sharedDebugFixture();
    await ui.dispatch("debug-on");
    const viewportId = await screenshot();
    const pending = Promise.withResolvers();
    ui.chrome.debugger.sendCommand.mockResolvedValueOnce({}).mockReturnValueOnce(pending.promise);
    await command("click_at_xy", { ...binding, viewportId, x: 12, y: 16 });
    expect(ui.snapshot().current.debug).toBe("attached");
    ui.chrome.debugger.onDetach.emit({ tabId: tab.id }, "canceled_by_user");
    pending.reject(Error("Chrome disconnected"));
    await ui.settle();
    expect(ui.ports[0].postMessage.mock.lastCall[0]).toMatchObject({
      error: "operation_uncertain",
    });
    expect(ui.snapshot().current.debug).toBe("interrupted");
    expect(ui.chrome.debugger.sendCommand).toHaveBeenCalledTimes(2);
    expect(ui.chrome.debugger.detach).not.toHaveBeenCalled();
    expect(
      await command("click_at_xy", { ...binding, viewportId: await screenshot(), x: 12, y: 16 }),
    ).toMatchObject({ error: "debugger_unavailable" });
    expect(ui.chrome.debugger.attach).toHaveBeenCalledOnce();
  }));

test("failed detach stays visible after unsharing and the selected popup can retry it", () =>
  withTimers(async () => {
    const { ui, command, binding, screenshot } = await sharedDebugFixture();
    await ui.dispatch("debug-on");
    ui.chrome.debugger.detach.mockRejectedValue(new Error("unconfirmed"));
    const result = await command("click_at_xy", {
      ...binding,
      viewportId: await screenshot(),
      x: 12,
      y: 16,
    });
    expect(result).toMatchObject({ ok: true });
    expect(ui.snapshot().current.debug).toBe("releaseFailed");
    await ui.dispatch("stop");
    expect(ui.snapshot().current.debug).toBe("releaseFailed");
    ui.chrome.debugger.detach.mockResolvedValueOnce(undefined);
    await ui.dispatch("debug-retry-release");
    expect(ui.chrome.debugger.detach.mock.calls.length).toBeGreaterThan(1);
    expect(ui.snapshot().current.debug).toBe("unavailable");
    expect(ui.chrome.debugger.attach).toHaveBeenCalledOnce();
  }));

test("trusted navigation and editing keys match the desktop relay and Tab can move focus", () =>
  withTimers(async () => {
    const { ui, command, binding } = await sharedDebugFixture();
    await ui.dispatch("debug-on");
    for (const [key, code] of [
      ["Home", 36],
      ["End", 35],
      ["Backspace", 8],
      ["Delete", 46],
      ["Tab", 9],
    ]) {
      ui.chrome.debugger.sendCommand.mockClear();
      const result = await command("press_key", {
        ...binding,
        key,
        selector: "#target",
        expectedLabel: "Fixture",
        expectedRole: "textbox",
      });
      expect(result).toMatchObject({ ok: true });
      expect(
        ui.chrome.debugger.sendCommand.mock.calls.map(([, method, p]) => [
          method,
          p.type,
          p.key,
          p.windowsVirtualKeyCode,
        ]),
      ).toEqual([
        ["Input.dispatchKeyEvent", "rawKeyDown", key, code],
        ["Input.dispatchKeyEvent", "keyUp", key, code],
      ]);
    }
    expect(
      ui.executeScript.mock.calls.filter(([args]) => args.args[0] === "debug_key_target"),
    ).toHaveLength(14);
  }));

test("debug diagnostics include only bounded counts and status for redirect responses", () =>
  withTimers(async () => {
    const { ui, command, binding } = await sharedDebugFixture();
    await ui.dispatch("debug-on");
    const pending = command("diagnostics", binding);
    await ui.settle();
    for (const event of ui.debugEvents) {
      const source = { tabId: binding.tabId };
      event(source, "Network.requestWillBeSent", {
        redirectResponse: { status: 302, url: "https://secret.test/" },
      });
      event(source, "Network.requestWillBeSent", { request: { url: "https://secret.test/next" } });
      event(source, "Network.responseReceived", {
        response: { status: 200, url: "https://secret.test/next" },
      });
      event(source, "Runtime.consoleAPICalled", { type: "warning", args: ["DO_NOT_EXPORT"] });
    }
    await vi.advanceTimersByTimeAsync(350);
    const { value } = await pending.then(() => ui.ports[0].postMessage.mock.lastCall[0]);
    expect(value.debug).toMatchObject({
      console: { warning: 1 },
      network: { redirect: 1, success: 1 },
      events: [
        { kind: "http", status: 302 },
        { kind: "http", status: 200 },
        { kind: "console_warning" },
      ],
    });
    expect(JSON.stringify(value.debug)).not.toMatch(/secret\.test|DO_NOT_EXPORT/);
  }));

test("previous popup consent cannot enable a replacement document at the same URL", () =>
  withTimers(async () => {
    const { ui } = await sharedDebugFixture();
    const staleBinding = ui.snapshot().current.debugBinding;
    ui.updated.emit(tab.id, { status: "loading" }, { ...tab, status: "loading" });
    await ui.settle();
    ui.updated.emit(tab.id, { status: "complete" }, { ...tab, status: "complete" });
    await ui.settle();
    expect(ui.snapshot().current.debugBinding).not.toBe(staleBinding);
    await ui.dispatch("debug-on", tab.id, staleBinding);
    expect(ui.snapshot().current.debug).toBe("off");
    await ui.dispatch("debug-on");
    expect(ui.snapshot().current.debug).toBe("enabled");
  }));

test("a restricted append preserves the existing share and sends failure only to its initiating port", () =>
  withTimers(async () => {
    const ui = fixture(english);
    await ui.invoke();
    const [relay] = ui.ports;
    relay.onMessage.emit({ type: "ready" });
    const observer = ui.open();
    await ui.settle();
    ui.executeScript.mockRejectedValueOnce(Error("Browser access denied"));
    const failed = await ui.invoke(other);
    expect(ui.receipt(failed)).toEqual({
      type: "action-result",
      id: failed,
      error: "unsupportedTitle",
    });
    expect(ui.receipt(failed, observer)).toBeUndefined();
    for (const port of [ui.popup, observer]) {
      expect(ui.snapshot(port)).toMatchObject({ state: "active", tabs: [{ id: tab.id }] });
      expect(ui.snapshot(port)).not.toHaveProperty("error");
    }
    expect(relay.disconnect).not.toHaveBeenCalled();
    expect(ui.ports).toHaveLength(1);
    await ui.invoke(other);
    expect(ui.snapshot()).toMatchObject({ tabs: [{ id: tab.id }, { id: other.id }] });
  }));
