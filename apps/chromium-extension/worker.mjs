import { sharedDocument } from "./document.mjs";

const nativeHost = "com.codexbun.shared_tab";
const prompt = (key, ...substitutions) => chrome.i18n.getMessage(key, substitutions);
const handshakeTimeout = 8000;
const maxTabs = 16;
const noGroup = -1;
const captureLifetime = 15_000;
const usageLifetime = 2_500;
// Leave room below the 64 KiB native-message ceiling for JSON and base64 framing.
const captureMaxBytes = 44_000;
let selectionGeneration = 0;
let captured;
let captureTimer;
let captureAttempt = 0;
const idle = ["", "shareTitle", "#31547b"];
const connecting = ["…", "connectingTitle", "#325b8c"];
const paused = ["Ⅱ", "popupPaused", "#805312"];
const using = ["•", "popupTabUsing", "#176546"];
const sharing = ["shareBadge", "stopOriginTitle", "#176546"];
const loading = ["!", "loadingTitle", "#805312"];
const restricted = ["!", "unsupportedTitle", "#805312"];
const unavailable = ["!", "unavailableTitle", "#9a3038"];
const disconnected = ["", "disconnectedTitle", "#9a3038"];
// The native port keeps the worker alive. Neither a worker restart nor a browser restart restores a share.
let active;
let lastError;
let desktopProbe;
let desktopStatus = "checking";
const popupClients = new Map();
const popupName = "sharing-popup";
const popupUrl = chrome.runtime.getURL("popup.html");
let actionUpdate = Promise.resolve();
let actionTabs = new Map();

function actionTitle(key, substitutions) {
  const localized = prompt(key, ...substitutions);
  const [sharedOrigin] = substitutions;
  if (!sharedOrigin || localized.includes(sharedOrigin)) return localized;
  // Older locale catalogs only have the generic stop prompt.
  const fallback = prompt("stopTitle");
  return fallback ? `${sharedOrigin} — ${fallback}` : sharedOrigin;
}

function tabStatus(group, member) {
  if (!member) return "unshared";
  if (!group.ready || member.joining) return "connecting";
  if (group.paused) return "paused";
  const inUse = member.inUse && member.inUse === member.identity;
  return !member.capturing && (member.usage || inUse) ? "using" : "shared";
}

async function writeAction([badge, title, color], scope = {}, sharedOrigin) {
  const text = badge === "shareBadge" ? prompt(badge) : badge;
  await Promise.allSettled([
    chrome.action.setBadgeBackgroundColor({ ...scope, color }),
    chrome.action.setBadgeText({ ...scope, text }),
    chrome.action.setTitle({
      ...scope,
      title: actionTitle(title, sharedOrigin ? [sharedOrigin] : []),
    }),
  ]);
}

function show(state, targetTabId) {
  const group = active;
  const tabs = new Map(
    [...(group?.tabs.values() || [])].map((member) => {
      const appearance = { connecting, paused, shared: sharing, using }[tabStatus(group, member)];
      return [member.tabId, [appearance, member.origin]];
    }),
  );
  if (!group && state !== idle && Number.isSafeInteger(targetTabId)) {
    tabs.set(targetTabId, [state]);
  }
  // Chrome API updates are ordered, including the removal of per-tab overrides.
  actionUpdate = actionUpdate
    .then(async () => {
      await Promise.allSettled([
        ...[...actionTabs.keys()]
          .filter((id) => !tabs.has(id))
          .map((tabId) => writeAction(idle, { tabId })),
        ...[...tabs]
          .filter(([id, [appearance, site]]) => {
            const old = actionTabs.get(id);
            return old?.[0] !== appearance || old?.[1] !== site;
          })
          .map(([tabId, [appearance, site]]) =>
            writeAction(appearance, { tabId }, appearance === sharing ? site : undefined),
          ),
      ]);
      actionTabs = tabs;
    })
    .catch(() => {});
}

function pageIndicator(member, identity, label) {
  // Serialize only indicator updates; late writes cannot recreate a cleared notice.
  member.indicatorUpdate = (member.indicatorUpdate || Promise.resolve())
    .then(async () => {
      if (label && (member.identity !== identity || member.usage !== label || member.capturing))
        return;
      const frame = await inDocument(member.tabId, identity.documentId, [
        "usage",
        null,
        label || null,
        null,
        member.indicatorOwner,
      ]);
      return Boolean(frame.result?.ok);
    })
    .catch(() => false);
  return member.indicatorUpdate;
}

function clearUsage(member, identity = member.identity) {
  if (!member.usage) return member.indicatorUpdate;
  member.usage = undefined;
  clearTimeout(member.usageTimer);
  if (identity) return pageIndicator(member, identity);
}

function markUsage(group, member, identity) {
  if (!present(group, member) || group.paused || member.identity !== identity || member.capturing)
    return;
  clearTimeout(member.usageTimer);
  const usage = { text: prompt("popupTabUsing") };
  member.usage = usage;
  void pageIndicator(member, identity, usage);
  member.usageTimer = setTimeout(() => {
    clearUsage(member);
    publishGroup(group);
  }, usageLifetime);
}

function clearJoin(member) {
  clearTimeout(member.joinTimer);
  member.joinTimer = undefined;
  member.joinClient = undefined;
}

function finish(session, state = idle, closePort = true, targetTabId = firstTab(session)?.tabId) {
  if (active !== session) return;
  active = undefined;
  for (const member of session.tabs.values()) {
    clearJoin(member);
    clearUsage(member);
    stopDebug(member, true);
  }
  clearCapture();
  clearTimeout(session.timer);
  if (closePort) session.port?.disconnect();
  if (session.ready && popupClients.size > 0) observeDesktop();
  publish(state, targetTabId);
}

function stop(session) {
  finish(session);
}

function present(group, tab) {
  return active === group && group.tabs.get(tab.tabId) === tab;
}

function firstTab(group) {
  return (
    [...group.tabs.values()].find((member) => !member.joining) || group.tabs.values().next().value
  );
}

function canGroup(group, windowId) {
  return (
    typeof chrome.tabs.group === "function" &&
    [...group.tabs.values()].filter(
      (member) => !member.joining && member.windowId === windowId && member.groupId === noGroup,
    ).length > 1
  );
}

function publishGroup(group) {
  if (active !== group) return;
  if (!group.ready) publish(connecting);
  else if (group.paused) publish(paused);
  else publish(sharing);
}

function drop(group, tab, state = idle) {
  if (!present(group, tab)) return;
  clearJoin(tab);
  if (captured?.member === tab) clearCapture();
  clearUsage(tab);
  stopDebug(tab, true);
  group.tabs.delete(tab.tabId);
  tab.generation++;
  if (!tab.joining) group.nextGeneration.set(tab.tabId, tab.generation);
  // A pending addition alone must not keep an otherwise empty native session alive.
  if (!group.tabs.size || firstTab(group).joining) finish(group, state, true, tab.tabId);
  else publishGroup(group);
}

function clearCapture() {
  captured = undefined;
  clearTimeout(captureTimer);
}

function selectionChanged() {
  selectionGeneration++;
  for (const member of active?.tabs.values() || []) member.visualFrame = undefined;
  clearCapture();
  broadcast();
}

async function compressCapture(dataURL) {
  const bitmap = await createImageBitmap(await (await fetch(dataURL)).blob());
  try {
    for (const bound of [1200, 850, 640, 420, 300, 220, 160, 100]) {
      const scale = Math.min(1, bound / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(bitmap.width * scale)),
        Math.max(1, Math.round(bitmap.height * scale)),
      );
      canvas
        .getContext("2d", { alpha: false })
        .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = await canvas.convertToBlob({ type: "image/png" });
      if (image.type !== "image/png" || image.size > captureMaxBytes) continue;
      const bytes = new Uint8Array(await image.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 4096) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 4096));
      }
      return {
        mimeType: "image/png",
        data: btoa(binary),
        width: canvas.width,
        height: canvas.height,
      };
    }
  } finally {
    bitmap.close();
  }
  throw new Error("Screenshot exceeds native payload budget");
}

// Debugger sessions are owned by one authorized action on one shared top-level document.
const debugLeases = new Map();
const debugKeyCodes = new Map([
  ["Enter", 13],
  ["Escape", 27],
  ["ArrowLeft", 37],
  ["ArrowUp", 38],
  ["ArrowRight", 39],
  ["ArrowDown", 40],
  ["Home", 36],
  ["End", 35],
  ["Backspace", 8],
  ["Delete", 46],
  ["Tab", 9],
]);
const viewportKeys = [
  "width",
  "height",
  "scrollX",
  "scrollY",
  "ratio",
  "visualWidth",
  "visualHeight",
  "offsetX",
  "offsetY",
  "scale",
];
const sameViewport = (a, b) =>
  a &&
  b &&
  viewportKeys.every(
    (key) =>
      Number.isFinite(a[key]) && Number.isFinite(b[key]) && Math.abs(a[key] - b[key]) <= 0.01,
  );

function debugAvailable() {
  return Boolean(
    chrome.debugger?.attach && chrome.debugger?.sendCommand && chrome.debugger?.detach,
  );
}

function debugState(group, member, tabId = member?.tabId) {
  const lease = debugLeases.get(tabId);
  if (lease?.releaseFailed) return "releaseFailed";
  if (!member || !group.ready || !debugAvailable()) return "unavailable";
  if (member.debugInterrupted) return "interrupted";
  if (!member.debugEnabled || group.paused) return "off";
  return lease?.member === member && lease.attached && !lease.cancelled ? "attached" : "enabled";
}

function stopDebug(member, revoke = false) {
  if (revoke) member.debugEnabled = false;
  member.visualFrame = undefined;
  const lease = debugLeases.get(member.tabId);
  if (lease?.member === member) {
    lease.cancelled = true;
    if (lease.attached) void releaseDebug(lease);
  }
}

function releaseDebug(lease) {
  if (lease.releasePromise) return lease.releasePromise;
  if (!lease.attached) return Promise.resolve();
  lease.releasing = true;
  lease.releasePromise = (async () => {
    try {
      await chrome.debugger.detach(lease.target);
      lease.attached = false;
      lease.releaseFailed = false;
    } catch {
      if (lease.attached) {
        lease.releaseFailed = true;
        lease.member.debugInterrupted = true;
        lease.member.debugEnabled = false;
      }
    }
  })().finally(() => {
    lease.releasing = false;
    lease.releasePromise = undefined;
    if (!lease.attached && lease.finished && debugLeases.get(lease.target.tabId) === lease)
      debugLeases.delete(lease.target.tabId);
    if (active) publishGroup(active);
    else broadcast();
  });
  return lease.releasePromise;
}

async function debugViewport(member, identity) {
  const frame = await inDocument(member.tabId, identity.documentId, [
    "debug_viewport",
    identity.url,
  ]);
  return frame.result?.ok ? frame.result.value : undefined;
}

function debugPoints(message, visual) {
  const points = message.op === "click_at_xy" ? [{ x: message.x, y: message.y }] : message.path;
  if (
    !Array.isArray(points) ||
    !visual ||
    points.length < (message.op === "drag" ? 2 : 1) ||
    points.length > 24
  )
    return;
  const { width, height } = visual.viewport;
  if (
    !points.every(
      (point) =>
        point &&
        Number.isInteger(point.x) &&
        Number.isInteger(point.y) &&
        point.x >= 0 &&
        point.y >= 0 &&
        point.x <= 8191 &&
        point.y <= 8191 &&
        point.x < width &&
        point.y < height,
    )
  )
    return;
  return points.map(({ x, y }) => ({ x, y }));
}

const metrics = new Map([
  ["LayoutCount", "layoutCount"],
  ["RecalcStyleCount", "styleRecalcCount"],
  ["LayoutDuration", "layoutMs"],
  ["RecalcStyleDuration", "styleRecalcMs"],
  ["ScriptDuration", "scriptMs"],
  ["TaskDuration", "taskMs"],
]);

async function collectDebugDiagnostics(member, identity, guard, send) {
  const count = {
    console: { error: 0, warning: 0 },
    exceptions: 0,
    network: { success: 0, redirect: 0, clientError: 0, serverError: 0, failed: 0 },
  };
  const events = [];
  let sampleStart;
  const record = (kind, status) => {
    if (sampleStart === undefined || events.length >= 12) return;
    events.push({
      kind,
      elapsedMs: Math.min(350, Math.max(0, Math.round(performance.now() - sampleStart))),
      ...(status && { status }),
    });
  };
  const bump = (data, key) => {
    data[key] = Math.min(1000, data[key] + 1);
  };
  const event = (source, method, payload) => {
    if (source.tabId !== member.tabId || source.sessionId || !guard() || sampleStart === undefined)
      return;
    if (method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(payload?.type)) {
      bump(count.console, payload.type);
      record(payload.type === "error" ? "console_error" : "console_warning");
    }
    if (method === "Runtime.exceptionThrown") {
      bump(count, "exceptions");
      record("exception");
    }
    if (method === "Network.loadingFailed") {
      bump(count.network, "failed");
      record("failed");
    }
    if (method === "Network.responseReceived" || method === "Network.requestWillBeSent") {
      const redirect = method === "Network.requestWillBeSent";
      const status = redirect ? payload?.redirectResponse?.status : payload?.response?.status;
      if (redirect && (status < 300 || status > 399)) return;
      if (!Number.isInteger(status) || status < 100 || status > 599) return;
      if (status >= 200)
        bump(
          count.network,
          ["success", "redirect", "clientError", "serverError"][Math.floor(status / 100) - 2],
        );
      record("http", status);
    }
  };
  chrome.debugger.onEvent.addListener(event);
  try {
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Performance.enable");
    sampleStart = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 350));
    sampleStart = undefined;
    const observed = await send("Performance.getMetrics");
    const metricSummary = {};
    for (const sample of observed?.metrics ?? []) {
      const key = metrics.get(sample.name);
      if (key && Number.isFinite(sample.value) && sample.value >= 0) {
        metricSummary[key] = Math.min(
          1e9,
          Math.round(sample.value * (key.endsWith("Ms") ? 1000 : 1)),
        );
      }
    }
    const frame = await inDocument(member.tabId, identity.documentId, [
      "diagnostics",
      identity.url,
    ]);
    if (!guard()) return { ok: false, error: "stale_share" };
    if (!frame.result?.ok) return frame.result || { ok: false, error: "stale_share" };
    return {
      ok: true,
      value: {
        ...frame.result.value,
        debug: { sampleMs: 350, ...count, performance: metricSummary, events },
      },
    };
  } finally {
    chrome.debugger.onEvent.removeListener(event);
  }
}

async function performDebug(session, member, message) {
  const identity = member.identity;
  if (!member.debugEnabled || member.debugInterrupted || !debugAvailable())
    return { ok: false, error: "debugger_unavailable" };
  if (debugLeases.has(member.tabId) || member.running || member.capturing)
    return { ok: false, error: "busy" };
  const input = ["click_at_xy", "drag", "move_path"].includes(message.op);
  const keyboard = message.op === "press_key";
  const visual = member.visualFrame;
  const points = input && debugPoints(message, visual);
  if (
    input &&
    (!points ||
      message.viewportId !== visual.id ||
      visual.identity !== identity ||
      visual.selection !== selectionGeneration ||
      visual.expires <= Date.now())
  )
    return { ok: false, error: "viewport_changed" };
  const lease = { member, target: { tabId: member.tabId }, cancelled: false, attached: false };
  debugLeases.set(member.tabId, lease);
  member.running = true;
  member.inUse = identity;
  if (input || keyboard) member.visualFrame = undefined;
  publishGroup(session);
  const guard = () =>
    debugLeases.get(member.tabId) === lease &&
    !lease.cancelled &&
    present(session, member) &&
    !session.paused &&
    !member.navigating &&
    member.debugEnabled &&
    member.identity === identity &&
    (!input || visual.selection === selectionGeneration);
  let viewportChanged = false;
  const recheck = async () => {
    if (!guard()) throw Error("Target changed");
    const selected = input || keyboard ? await focusedTab() : undefined;
    if (
      (input || keyboard) &&
      (selected?.id !== member.tabId ||
        selected.windowId !== member.windowId ||
        selected.url !== identity.url)
    ) {
      viewportChanged = input;
      throw Error("Selection changed");
    }
    const live = await debugViewport(member, identity);
    if (!guard() || !live) throw Error("Target changed");
    if (input && (visual.expires <= Date.now() || !sameViewport(visual.viewport, live))) {
      viewportChanged = true;
      throw Error("Viewport changed");
    }
  };
  const send = async (method, params) => {
    if (!guard() || !lease.attached) throw Error("Debugger unavailable");
    return await chrome.debugger.sendCommand(lease.target, method, params);
  };
  const keyCode = keyboard && debugKeyCodes.get(message.key);
  const keyBinding = async () => {
    if (!keyCode) return false;
    const frame = await inDocument(member.tabId, identity.documentId, [
      "debug_key_target",
      identity.url,
      message.selector,
      message.expectedLabel,
      message.expectedRole,
      null,
      message.key,
    ]);
    return guard() && frame.result?.ok;
  };
  let keyPressed = false;
  const keyEvent = (type) =>
    send("Input.dispatchKeyEvent", {
      type,
      key: message.key,
      code: message.key,
      windowsVirtualKeyCode: keyCode,
    });
  let mayHaveDispatched = false;
  let pressed = false;
  let lastPoint;
  try {
    await clearUsage(member);
    await recheck();
    if (keyboard && !(await keyBinding())) return { ok: false, error: "control_not_actionable" };
    await chrome.debugger.attach(lease.target, "1.3");
    lease.attached = !lease.detached;
    await recheck();
    publishGroup(session);
    if (message.op === "diagnostics")
      return await collectDebugDiagnostics(member, identity, guard, send);
    if (keyboard) {
      if (!(await keyBinding())) return { ok: false, error: "control_not_actionable" };
      mayHaveDispatched = true;
      keyPressed = true;
      await keyEvent("rawKeyDown");
      // Tab intentionally moves focus. Release the same key only on the still-bound tab.
      await recheck();
      if (message.key !== "Tab" && !(await keyBinding()))
        return { ok: false, error: "operation_uncertain" };
      keyPressed = false;
      await keyEvent("keyUp");
      return { ok: true, value: { dispatched: true } };
    }
    const mouse = async (type, point, button, buttons) => {
      await recheck();
      const hit = await inDocument(member.tabId, identity.documentId, [
        "debug_hit",
        identity.url,
        point,
      ]);
      if (!guard() || !hit.result?.ok) {
        viewportChanged = true;
        throw Error("Unsafe point");
      }
      mayHaveDispatched = true;
      lastPoint = point;
      if (type === "mousePressed") pressed = true;
      if (type === "mouseReleased") pressed = false;
      await send("Input.dispatchMouseEvent", {
        ...point,
        type,
        button,
        buttons,
        clickCount: button === "left" ? 1 : 0,
      });
    };
    await mouse("mouseMoved", points[0], "none", 0);
    if (message.op === "move_path") {
      for (const point of points.slice(1)) await mouse("mouseMoved", point, "none", 0);
      return { ok: true, value: { dispatched: true } };
    }
    await mouse("mousePressed", points[0], "left", 1);
    for (const point of points.slice(1)) await mouse("mouseMoved", point, "left", 1);
    await mouse("mouseReleased", points.at(-1), "left", 0);
    return { ok: true, value: { dispatched: true } };
  } catch {
    return {
      ok: false,
      error: mayHaveDispatched
        ? "operation_uncertain"
        : viewportChanged
          ? "viewport_changed"
          : lease.cancelled || !guard()
            ? "stale_share"
            : "debugger_unavailable",
    };
  } finally {
    if (keyPressed && guard() && lease.attached)
      await recheck()
        .then(() => keyEvent("keyUp"))
        .catch(() => {});
    if (pressed && lastPoint && guard() && lease.attached) {
      // Button-up only on the same authorized document. Never replay the gesture.
      await recheck()
        .then(() =>
          send("Input.dispatchMouseEvent", {
            ...lastPoint,
            type: "mouseReleased",
            button: "left",
            buttons: 0,
            clickCount: 1,
          }),
        )
        .catch(() => {});
    }
    if (debugLeases.get(member.tabId) === lease) {
      await releaseDebug(lease);
      lease.finished = true;
      if (!lease.attached) debugLeases.delete(member.tabId);
    }
    member.running = false;
    member.inUse = undefined;
    publishGroup(session);
  }
}

chrome.debugger?.onDetach?.addListener((source) => {
  const lease = debugLeases.get(source.tabId);
  if (!lease || source.sessionId) return;
  lease.detached = true;
  lease.attached = false;
  if (lease.finished) debugLeases.delete(source.tabId);
  if (!lease.releasing || lease.releaseFailed) {
    lease.releaseFailed = false;
    lease.member.debugInterrupted = true;
    stopDebug(lease.member, true);
    if (active) publishGroup(active);
    else broadcast();
  }
});

function canCapture(group, member) {
  return Boolean(
    group.ready &&
    !group.paused &&
    member?.identity &&
    !member.navigating &&
    !member.capturing &&
    typeof chrome.tabs.captureVisibleTab === "function",
  );
}

async function capture(group, member, client, port) {
  const identity = member.identity;
  const selection = selectionGeneration;
  const attempt = ++captureAttempt;
  member.visualFrame = undefined;
  clearCapture();
  member.capturing = true;
  const cleared = identity && (member.usage ? clearUsage(member) : pageIndicator(member, identity));
  publishGroup(group);
  const stillCurrent = () =>
    present(group, member) &&
    !group.paused &&
    !member.navigating &&
    member.identity === identity &&
    selection === selectionGeneration &&
    attempt === captureAttempt;
  const verify = async () => {
    const tab = await focusedTab();
    if (
      !stillCurrent() ||
      !identity ||
      tab?.id !== member.tabId ||
      tab.windowId !== member.windowId ||
      tab.url !== identity.url
    )
      return false;
    const frame = await inDocument(member.tabId, identity.documentId, ["identity", identity.url]);
    return stillCurrent() && frame.result?.ok && frame.result.value.url === identity.url;
  };
  try {
    if ((cleared && !(await cleared)) || popupClients.get(port) !== client || !(await verify()))
      throw new Error("Stale capture target");
    const viewport = await debugViewport(member, identity).catch(() => undefined);
    if (!stillCurrent()) throw new Error("Capture target changed");
    const raw = await chrome.tabs.captureVisibleTab(member.windowId, {
      format: "jpeg",
      quality: 70,
    });
    if (!(await verify())) throw new Error("Capture target changed");
    const image = await compressCapture(raw);
    if (!(await verify())) throw new Error("Capture target changed");
    const afterViewport =
      viewport && (await debugViewport(member, identity).catch(() => undefined));
    if (!stillCurrent()) throw new Error("Capture target changed");
    const token = {
      group,
      visual:
        sameViewport(viewport, afterViewport) &&
        viewport.scale === 1 &&
        viewport.offsetX === 0 &&
        viewport.offsetY === 0
          ? {
              id: crypto.randomUUID().replaceAll("-", ""),
              viewport,
              identity,
              selection,
              expires: Date.now() + captureLifetime,
            }
          : undefined,
      member,
      identity,
      selection,
      image,
      expires: Date.now() + captureLifetime,
    };
    captured = token;
    captureTimer = setTimeout(() => {
      if (captured === token) {
        clearCapture();
        broadcast();
      }
    }, captureLifetime);
  } catch {
    return "popupCaptureFailed";
  } finally {
    member.capturing = false;
    publishGroup(group);
  }
}

function origin(url) {
  try {
    const parsed = new URL(url);
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password) {
      return parsed.origin;
    }
  } catch {
    // A restricted Chrome page or a missing committed URL cannot be shared.
  }
}

async function inDocument(tabId, documentId, args) {
  const [frame] = await chrome.scripting.executeScript({
    target:
      documentId === undefined ? { tabId, frameIds: [0] } : { tabId, documentIds: [documentId] },
    world: "ISOLATED",
    func: sharedDocument,
    args,
  });
  if (
    !frame ||
    frame.frameId !== 0 ||
    !frame.documentId ||
    (documentId && frame.documentId !== documentId)
  ) {
    throw new Error("Shared top-level document no longer exists");
  }
  return frame;
}

function identityFor(group, tab, frame) {
  return {
    ...frame.result.value,
    tabId: tab.tabId,
    documentId: frame.documentId,
    shareId: group.shareId,
    generation: tab.generation,
  };
}

async function refresh(group, member, tab, generation = member.generation) {
  const current = () =>
    present(group, member) && member.generation === generation && member.navigating;
  if (!current() || group.paused || tab.status !== "complete") return;
  if (!tab.url || origin(tab.url) !== member.origin) {
    drop(group, member);
    return;
  }
  try {
    const frame = await inDocument(member.tabId, undefined, ["identity", tab.url]);
    if (!current()) return;
    if (!frame.result?.ok || origin(frame.result.value.url) !== member.origin) {
      drop(group, member);
      return;
    }
    member.identity = identityFor(group, member, frame);
    member.navigating = false;
    member.title = frame.result.value.title || member.title;
    broadcast();
  } catch {
    if (current()) drop(group, member);
  }
}

function validOpenUrl(value) {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^https?:\/\/[^/\\]/.test(value) ||
    /[\s\\\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.href === value;
  } catch {
    return false;
  }
}

const effects = new Set([
  "click",
  "fill",
  "press_key",
  "hover",
  "scroll",
  "open_url",
  "select_option",
  "choose_file",
]);
const observations = new Set([
  "identity",
  "read",
  "controls",
  "wait_for_element",
  "diagnostics",
  "inspect_styles",
]);

async function routeNativeMessage(session, message) {
  if (message?.type === "ready") {
    markNativeShareReady(session);
    return;
  }
  if (
    message?.type !== "command" ||
    typeof message.id !== "string" ||
    active !== session ||
    !session.ready
  )
    return;
  const { id, op, selector, expectedLabel, expectedRole, text, key } = message;
  const reply = (payload) => {
    if (active === session) session.port.postMessage({ type: "result", id, ...payload });
  };
  if (op === "revoke" && message.shareId === session.shareId) {
    reply({ ok: true, value: { revoked: true } });
    // Let the native relay flush its response to the desktop before it closes the port.
    finish(session, idle, false);
    return;
  }
  const boundIdentity =
    op === "identity" && (message.tabId !== undefined || message.shareId !== undefined);
  if ((op !== "identity" || boundIdentity) && message.shareId !== session.shareId) {
    reply({ ok: false, error: "stale_share" });
    return;
  }
  if (session.paused) {
    reply({ ok: false, error: "paused", ...(op === "identity" && { shareId: session.shareId }) });
    return;
  }
  if (op === "group_status") {
    reply({ ok: true, value: { active: true } });
    return;
  }
  if (op === "list_tabs") {
    reply({
      ok: true,
      value: {
        tabs: [...session.tabs.values()]
          .filter((tab) => !tab.joining)
          .map(({ tabId, title, origin }) => ({ tabId, title: title.slice(0, 512), origin })),
      },
    });
    return;
  }
  const member =
    op === "identity" && !boundIdentity
      ? [...session.tabs.values()].find((tab) => tab.identity && !tab.navigating) ||
        firstTab(session)
      : session.tabs.get(message.tabId);
  if (!member || member.joining) {
    reply({ ok: false, error: boundIdentity ? "tab_unavailable" : "stale_share" });
    return;
  }
  if (
    op !== "identity" &&
    (!member.identity ||
      message.documentId !== member.identity.documentId ||
      message.generation !== member.identity.generation ||
      message.url !== member.identity.url)
  ) {
    reply({ ok: false, error: "stale_share" });
    return;
  }
  if (op === "capture_screenshot") {
    const token = captured;
    if (
      !token ||
      token.group !== session ||
      token.member !== member ||
      token.identity !== member.identity ||
      token.selection !== selectionGeneration ||
      token.expires <= Date.now()
    ) {
      reply({ ok: false, error: "capture_not_allowed" });
      return;
    }
    const attempt = captureAttempt;
    clearCapture();
    member.visualFrame = undefined;
    const selected = await focusedTab().catch(() => undefined);
    const verified = await inDocument(member.tabId, token.identity.documentId, [
      "identity",
      token.identity.url,
    ]).catch(() => undefined);
    if (
      !present(session, member) ||
      session.paused ||
      token.expires <= Date.now() ||
      attempt !== captureAttempt ||
      token.selection !== selectionGeneration ||
      token.identity !== member.identity ||
      !verified?.result?.ok ||
      verified.result.value.url !== token.identity.url ||
      selected?.id !== member.tabId ||
      selected.windowId !== member.windowId ||
      selected.url !== token.identity.url
    ) {
      reply({ ok: false, error: "stale_share" });
    } else {
      member.visualFrame = token.visual;
      reply({
        ok: true,
        value: {
          ...token.image,
          ...(token.visual && {
            viewport: {
              id: token.visual.id,
              width: token.visual.viewport.width,
              height: token.visual.viewport.height,
              imageWidth: token.image.width,
              imageHeight: token.image.height,
            },
          }),
        },
      });
    }
    broadcast();
    return;
  }
  if (
    ["click_at_xy", "drag", "move_path"].includes(op) ||
    ((op === "diagnostics" || (op === "press_key" && debugKeyCodes.has(message.key))) &&
      member.debugEnabled &&
      debugAvailable())
  ) {
    reply(await performDebug(session, member, message));
    return;
  }
  if (!observations.has(op) && !effects.has(op)) {
    reply({ ok: false, error: "unsupported" });
    return;
  }
  if (member.running || member.navigating || !member.identity) {
    reply({ ok: false, error: "busy" });
    return;
  }
  if (op === "open_url" && !validOpenUrl(message.targetUrl)) {
    reply({ ok: false, error: "unsupported" });
    return;
  }
  member.running = true;
  const identity = member.identity;
  const generation = member.generation;
  if (op !== "identity") {
    member.inUse = identity;
    publishGroup(session);
  }
  try {
    if (op === "open_url") {
      await clearUsage(member);
      if (!present(session, member) || session.paused || member.identity !== identity) {
        reply({ ok: false, error: "stale_share" });
        return;
      }
      const before = await inDocument(member.tabId, identity.documentId, [
        "identity",
        identity.url,
      ]);
      if (
        !present(session, member) ||
        session.paused ||
        member.navigating ||
        member.identity !== identity ||
        !before.result?.ok ||
        before.result.value.url !== identity.url
      ) {
        reply({ ok: false, error: "stale_share" });
        return;
      }
      const created = await chrome.tabs.create({
        windowId: member.windowId,
        url: message.targetUrl,
        active: false,
      });
      if (!Number.isSafeInteger(created?.id)) {
        reply({ ok: false, error: "operation_uncertain" });
        return;
      }
      markUsage(session, member, identity);
      reply({ ok: true, value: { dispatched: true } });
      return;
    }
    if (op !== "identity") {
      await clearUsage(member);
      if (!present(session, member) || session.paused || member.identity !== identity) {
        reply({ ok: false, error: "stale_share" });
        return;
      }
    }
    const frame = await inDocument(member.tabId, identity.documentId, [
      op,
      identity.url,
      selector ?? null,
      expectedLabel ?? null,
      expectedRole ?? null,
      text ?? null,
      key ?? null,
      op === "controls" ? (message.controlOffset ?? null) : null,
    ]);
    if (active !== session) return;
    if (!present(session, member) || member.generation !== generation) {
      // A successful receipt returned from the exact old document remains evidence of dispatch.
      if (effects.has(op) && frame.result?.ok && frame.result.value?.dispatched === true) {
        reply(frame.result);
        return;
      }
      reply({ ok: false, error: effects.has(op) ? "operation_uncertain" : "stale_share" });
      return;
    }
    if (
      !frame.result ||
      frame.result.error === "stale_share" ||
      frame.result.error === "unsupported"
    ) {
      reply({
        ok: false,
        error: frame.result?.error ?? (effects.has(op) ? "operation_uncertain" : "stale_share"),
      });
      return;
    }
    if (frame.result.ok && frame.result.value?.dispatched !== false && op !== "identity") {
      markUsage(session, member, identity);
    }
    reply(
      op === "identity" && frame.result.ok
        ? { ok: true, value: identityFor(session, member, frame) }
        : frame.result,
    );
  } catch {
    // The failure to receive an execution result cannot prove no effect ran.
    reply({ ok: false, error: effects.has(op) ? "operation_uncertain" : "stale_share" });
  } finally {
    member.running = false;
    if (op !== "identity") {
      member.inUse = undefined;
      publishGroup(session);
    }
  }
}

function memberFrom(group, tab) {
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    groupId: tab.groupId,
    origin: origin(tab.url),
    title: tab.title || "",
    generation: group.nextGeneration.get(tab.id) ?? 0,
    indicatorOwner: crypto.randomUUID(),
    joining: true,
    running: false,
    navigating: false,
  };
}

async function start(tab, client, port, remaining) {
  const existing = active;
  if (existing && (!existing.ready || existing.resuming || existing.tabs.has(tab.id)))
    return "popupActionFailed";
  if (existing?.tabs.size >= maxTabs) return "popupGroupFull";
  if (tab.status === "loading") {
    if (!existing) publish(loading, tab.id);
    return loading[1];
  }
  if (!Number.isSafeInteger(tab.id) || !origin(tab.url)) {
    if (!existing) publish(restricted, tab.id);
    return restricted[1];
  }
  const group = existing || {
    shareId: crypto.randomUUID(),
    tabs: new Map(),
    nextGeneration: new Map(),
    paused: false,
    ready: false,
  };
  const member = memberFrom(group, tab);
  group.tabs.set(tab.id, member);
  if (!existing) {
    active = group;
    group.timer = setTimeout(() => finish(group, unavailable), remaining);
    publish(connecting);
  } else {
    // Only the initiating popup can complete this reservation. Bound both async checks.
    member.joinClient = client;
    member.joinTimer = setTimeout(() => drop(group, member), remaining);
  }
  try {
    const frame = await inDocument(tab.id, undefined, ["identity", tab.url]);
    if (!present(group, member)) return "popupActionFailed";
    if (
      !frame.result?.ok ||
      origin(frame.result.value.url) !== member.origin ||
      (existing && (popupClients.get(port) !== client || (await focusedTab())?.id !== tab.id))
    ) {
      drop(group, member, restricted);
      return restricted[1];
    }
    if (!present(group, member)) return "popupActionFailed";
    member.title = frame.result.value.title || member.title;
    clearJoin(member);
    member.identity = group.paused ? undefined : identityFor(group, member, frame);
    member.navigating = group.paused;
    member.joining = false;
  } catch {
    drop(group, member, restricted);
    return restricted[1];
  }
  if (existing) {
    publishGroup(group);
    return;
  }
  return openNativeShare(group);
}

function markNativeShareReady(group) {
  if (active !== group || group.ready) return;
  clearTimeout(group.timer);
  group.ready = true;
  clearDesktopProbe();
  desktopStatus = "checking";
  publishGroup(group);
}

function openNativeShare(group) {
  try {
    const native = chrome.runtime.connectNative(nativeHost);
    group.port = native;
    native.onMessage.addListener((message) => {
      void routeNativeMessage(group, message).catch(() => finish(group, disconnected));
    });
    native.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish(group, group.ready ? disconnected : unavailable, false);
    });
    native.postMessage({ type: "open" });
  } catch {
    finish(group, unavailable);
    return unavailable[1];
  }
}

function publish(state, targetTabId) {
  lastError = state[0] === "!" || state === disconnected ? state[1] : undefined;
  show(state, targetTabId);
  broadcast();
}

function clearDesktopProbe() {
  const probe = desktopProbe;
  desktopProbe = undefined;
  clearTimeout(probe?.timer);
  probe?.port.disconnect();
}

function observeDesktop() {
  clearDesktopProbe();
  desktopStatus = "checking";
  broadcast();
  let probe;
  function unavailableStatus(status = "unavailable") {
    if (desktopProbe !== probe) return;
    clearDesktopProbe();
    desktopStatus = status;
    broadcast();
  }
  try {
    const port = chrome.runtime.connectNative(nativeHost);
    probe = { port, timer: setTimeout(unavailableStatus, handshakeTimeout) };
    desktopProbe = probe;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      unavailableStatus(desktopStatus === "online" ? "offline" : "unavailable");
    });
    port.onMessage.addListener((message) => {
      if (desktopProbe !== probe) return;
      if (message?.type === "offline") {
        unavailableStatus("offline");
        return;
      }
      if (message?.type !== "online") return;
      clearTimeout(probe.timer);
      desktopStatus = "online";
      if (!active && lastError === disconnected[1]) {
        publish(idle);
        return;
      }
      broadcast();
    });
    port.postMessage({ type: "observe" });
  } catch {
    unavailableStatus();
  }
}

async function focusedTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

function debugBinding(member) {
  const identity = member?.identity;
  return identity && `${identity.shareId}:${member.generation}:${identity.documentId}`;
}

function sendSnapshot(port) {
  const client = popupClients.get(port);
  if (!client) return;
  const sequence = ++client.sequence;
  void focusedTab()
    .catch(() => undefined)
    .then((tab) => {
      if (popupClients.get(port) !== client || client.sequence !== sequence) return;
      const site = origin(tab?.url);
      const session = active;
      const currentMember = session?.tabs.get(tab?.id);
      const current = {
        id: tab?.id ?? -1,
        title: tab?.title || "",
        origin: site || "",
        available: Boolean(Number.isInteger(tab?.id) && site && tab.status !== "loading"),
        debug: debugState(session, currentMember, tab?.id),
        debugBinding: debugBinding(currentMember),
        status: tabStatus(session, session?.tabs.get(tab?.id)),
      };
      client.current = { ...current, url: tab?.url };
      port.postMessage({
        state: session
          ? session.paused
            ? "paused"
            : session.ready
              ? "active"
              : "connecting"
          : lastError
            ? "error"
            : "idle",
        current,
        desktopStatus: session?.ready ? "online" : desktopStatus,
        ...(session && {
          shared: {
            id: firstTab(session).tabId,
            title: firstTab(session).title,
            origin: firstTab(session).origin,
          },
          tabs: [...session.tabs.values()]
            .filter((member) => !member.joining || !session.ready)
            .map((member) => ({
              id: member.tabId,
              title: member.title,
              origin: member.origin,
              status: tabStatus(session, member),
              debug: debugState(session, member),
            })),
          canAdd: session.ready && !session.resuming && session.tabs.size < maxTabs,
          canGroup: canGroup(session, tab?.windowId),
          canCapture: canCapture(session, session.tabs.get(current.id)),
          captureReady: captured?.member.tabId === current.id,
        }),
        ...((lastError || (session?.tabs.size >= maxTabs && !session.tabs.has(current.id))) && {
          error: lastError || "popupGroupFull",
        }),
      });
    })
    .catch(() => closePopup(port));
}

function broadcast() {
  for (const port of popupClients.keys()) sendSnapshot(port);
}

async function popupAction(port, client, message) {
  const { action, tabId } = message;
  if (action === "refresh") {
    if (!active?.ready) observeDesktop();
    return;
  }
  if (!Number.isSafeInteger(tabId) || tabId < 0) return "popupActionFailed";
  if (action === "debug-retry-release") {
    const lease = debugLeases.get(tabId);
    const selected = await focusedTab();
    if (
      lease?.releaseFailed &&
      debugLeases.get(tabId) === lease &&
      popupClients.get(port) === client &&
      client.current?.id === tabId &&
      selected?.id === tabId
    ) {
      await releaseDebug(lease);
      return lease.releaseFailed ? "popupDebugReleaseFailed" : undefined;
    }
    return "popupActionFailed";
  }
  if (action === "share") {
    if (desktopStatus !== "online" && !active?.ready) return "popupActionFailed";
    // The initial lookup shares the request deadline and cannot turn an add into a new share.
    const deadline = performance.now() + handshakeTimeout;
    const session = active;
    const viewed = client.current;
    const tab = await focusedTab();
    const remaining = deadline - performance.now();
    if (
      remaining <= 0 ||
      active !== session ||
      popupClients.get(port) !== client ||
      (desktopStatus !== "online" && !active?.ready) ||
      tab?.id !== tabId ||
      viewed?.id !== tabId ||
      viewed.url !== tab.url
    ) {
      return "popupActionFailed";
    }
    return await start(tab, client, port, remaining);
  }
  const group = active;
  const member = group?.tabs.get(tabId);
  if (!group || !member) return "popupActionFailed";
  if (action === "stop") {
    stop(group);
    return;
  }
  if (action === "remove") {
    drop(group, member);
    return;
  }
  if (action === "capture") {
    if (client.current?.id === tabId && canCapture(group, member))
      return await capture(group, member, client, port);
    return "popupCaptureFailed";
  }
  if (action === "debug-on" || action === "debug-off") {
    const identity = member.identity;
    const generation = member.generation;
    const viewed = client.current;
    if (
      !debugAvailable() ||
      !group.ready ||
      group.paused ||
      !identity ||
      viewed?.id !== tabId ||
      (action === "debug-on" &&
        (viewed.debugBinding !== message.debugBinding ||
          message.debugBinding !== debugBinding(member)))
    )
      return "popupActionFailed";
    const selected = await focusedTab();
    if (
      !present(group, member) ||
      group.paused ||
      member.identity !== identity ||
      member.generation !== generation ||
      popupClients.get(port) !== client ||
      selected?.id !== tabId ||
      selected.url !== identity.url
    )
      return "popupActionFailed";
    if (action === "debug-on") {
      if (debugLeases.has(tabId)) return "popupActionFailed";
      member.debugEnabled = true;
      member.debugInterrupted = false;
    } else stopDebug(member, true);
    publishGroup(group);
    return;
  }
  if (action === "focus") {
    const target = await chrome.tabs.get(tabId);
    if (
      !present(group, member) ||
      popupClients.get(port) !== client ||
      !Number.isSafeInteger(target?.windowId)
    )
      return "popupActionFailed";
    await chrome.tabs.update(tabId, { active: true });
    if (present(group, member)) await chrome.windows.update(target.windowId, { focused: true });
    return;
  }
  if (!group.ready) return "popupActionFailed";
  if (action === "group") {
    const current = await focusedTab();
    const eligible = [];
    if (!Number.isSafeInteger(current?.windowId) || !canGroup(group, current.windowId))
      return "popupGroupUnavailable";
    for (const entry of group.tabs.values()) {
      if (entry.joining || entry.windowId !== current.windowId) continue;
      const target = await chrome.tabs.get(entry.tabId).catch(() => undefined);
      if (
        present(group, entry) &&
        target?.windowId === current.windowId &&
        entry.windowId === current.windowId
      ) {
        entry.groupId = target.groupId;
        if (target.groupId === noGroup) eligible.push(entry);
      }
    }
    if (active !== group || popupClients.get(port) !== client) return "popupActionFailed";
    const tabIds = eligible
      .filter(
        (entry) =>
          present(group, entry) && entry.windowId === current.windowId && entry.groupId === noGroup,
      )
      .map((entry) => entry.tabId);
    if (tabIds.length < 2) return "popupGroupUnavailable";
    const groupId = await chrome.tabs.group({ tabIds });
    for (const entry of eligible) {
      if (
        present(group, entry) &&
        entry.windowId === current.windowId &&
        tabIds.includes(entry.tabId)
      )
        entry.groupId = groupId;
    }
    broadcast();
    return;
  }
  if (action === "pause" && !group.paused) {
    clearCapture();
    group.paused = true;
    for (const entry of group.tabs.values()) {
      clearUsage(entry);
      stopDebug(entry, true);
      entry.generation++;
      entry.identity = undefined;
      entry.navigating = true;
    }
    publishGroup(group);
    return;
  }
  if (action === "resume" && group.paused && !group.resuming) {
    group.resuming = true;
    try {
      const ready = [];
      await Promise.all(
        [...group.tabs.values()]
          .filter((entry) => !entry.joining)
          .map(async (entry) => {
            const generation = entry.generation;
            try {
              const target = await chrome.tabs.get(entry.tabId);
              if (
                !present(group, entry) ||
                popupClients.get(port) !== client ||
                generation !== entry.generation
              )
                return;
              if (!target?.url || origin(target.url) !== entry.origin) {
                drop(group, entry);
                return;
              }
              if (target.status !== "complete") return;
              const frame = await inDocument(entry.tabId, undefined, ["identity", target.url]);
              if (
                !present(group, entry) ||
                popupClients.get(port) !== client ||
                generation !== entry.generation
              )
                return;
              if (!frame.result?.ok || origin(frame.result.value.url) !== entry.origin) {
                drop(group, entry);
                return;
              }
              ready.push({ entry, generation, frame });
            } catch {
              if (
                present(group, entry) &&
                popupClients.get(port) === client &&
                generation === entry.generation
              )
                drop(group, entry);
            }
          }),
      );
      if (active !== group || popupClients.get(port) !== client) return "popupActionFailed";
      for (const { entry, generation, frame } of ready) {
        if (!present(group, entry) || entry.generation !== generation) continue;
        entry.identity = identityFor(group, entry, frame);
        entry.title = frame.result.value.title || entry.title;
        entry.navigating = false;
      }
      if (ready.some(({ entry }) => present(group, entry) && entry.identity)) group.paused = false;
      else return "popupActionFailed";
      for (const entry of group.tabs.values()) {
        if (entry.joining || !entry.navigating) continue;
        const generation = entry.generation;
        void chrome.tabs
          .get(entry.tabId)
          .then((tab) => refresh(group, entry, tab, generation))
          .catch(() => {});
      }
    } finally {
      group.resuming = false;
      publishGroup(group);
    }
    return;
  }
  return "popupActionFailed";
}

async function routePopupMessage(port, client, message) {
  const id = message?.id;
  if (popupClients.get(port) !== client || !Number.isSafeInteger(id) || id <= client.lastRequest)
    return;
  client.lastRequest = id;
  let error;
  try {
    error = await popupAction(port, client, message);
  } catch {
    error = "popupActionFailed";
  }
  if (popupClients.get(port) !== client) return;
  try {
    port.postMessage({ type: "action-result", id, ...(error && { error }) });
  } catch {
    closePopup(port);
    return;
  }
  sendSnapshot(port);
}

function connectPopup(port) {
  if (
    port.name !== popupName ||
    port.sender?.id !== chrome.runtime.id ||
    port.sender.url !== popupUrl ||
    port.sender.tab
  ) {
    port.disconnect();
    return;
  }
  // Request order is local to a popup connection. Snapshot sequencing is independent.
  const client = { sequence: 0, lastRequest: 0 };
  popupClients.set(port, client);
  port.onDisconnect.addListener(() => closePopup(port));
  port.onMessage.addListener((message) => routePopupMessage(port, client, message));
  if (popupClients.size === 1 && !active?.ready) observeDesktop();
  else sendSnapshot(port);
}

chrome.runtime.onConnect.addListener(connectPopup);

function closePopup(port) {
  const client = popupClients.get(port);
  if (!client) return;
  popupClients.delete(port);
  const group = active;
  if (group) {
    for (const member of group.tabs.values()) {
      if (member.joinClient === client) drop(group, member);
    }
  }
  if (popupClients.size > 0) return;
  clearDesktopProbe();
  desktopStatus = "checking";
}

function closed(tabId) {
  const lease = debugLeases.get(tabId);
  if (lease) {
    lease.cancelled = true;
    lease.detached = true;
    lease.attached = false;
    debugLeases.delete(tabId);
  }
  const group = active;
  const member = group?.tabs.get(tabId);
  if (member) drop(group, member);
  else broadcast();
  // Only open tabs can rejoin with the same tab ID.
  group?.nextGeneration.delete(tabId);
}

chrome.tabs.onActivated.addListener(selectionChanged);
chrome.windows.onFocusChanged.addListener((windowId) => {
  // Switching to CodexBun does not choose a different Chrome tab.
  if (windowId >= 0) selectionChanged();
});
chrome.tabs.onDetached.addListener((tabId) => {
  const member = active?.tabs.get(tabId);
  if (member) {
    member.placement = undefined;
    member.windowId = -1;
    member.groupId = undefined;
  }
  selectionChanged();
});
chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => {
  const group = active;
  const member = group?.tabs.get(tabId);
  if (member) {
    const placement = {};
    member.placement = placement;
    member.windowId = newWindowId;
    member.groupId = undefined;
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (
          !present(group, member) ||
          member.placement !== placement ||
          tab?.windowId !== newWindowId
        )
          return;
        member.groupId = tab.groupId;
        broadcast();
      })
      .catch(() => {});
  }
  selectionChanged();
});
chrome.tabs.onRemoved.addListener(closed);
chrome.tabs.onReplaced.addListener((_added, removed) => closed(removed));
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  const transition = change.status === "loading" || change.url !== undefined;
  const group = active;
  const member = group?.tabs.get(tabId);
  if (!member) {
    if (tab.active && (transition || change.status === "complete" || change.title !== undefined))
      broadcast();
    return;
  }
  if (
    change.discarded ||
    (transition && (member.joining || !group.ready)) ||
    (change.url !== undefined && origin(change.url) !== member.origin)
  ) {
    drop(group, member);
    return;
  }
  if (member.windowId !== -1) {
    member.windowId = tab.windowId;
    member.groupId = tab.groupId;
    member.placement = undefined;
  }
  if (change.title !== undefined) member.title = tab.title || "";
  if (transition) {
    if (captured?.member === member) clearCapture();
    clearUsage(member);
    stopDebug(member, true);
    member.identity = undefined;
    member.generation++;
    member.navigating = true;
  }
  if (
    !group.paused &&
    member.navigating &&
    (change.status === "complete" || (change.url !== undefined && tab.status === "complete"))
  )
    void refresh(group, member, tab);
  if (
    transition ||
    change.status === "complete" ||
    change.title !== undefined ||
    change.groupId !== undefined
  )
    publishGroup(group);
});
