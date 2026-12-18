const states = {
  idle: "popupIdle",
  connecting: "popupConnecting",
  active: "popupActive",
  paused: "popupPaused",
  error: "popupError",
};
const tabLabels = {
  unshared: "popupTabUnshared",
  connecting: "popupConnecting",
  shared: "popupTabShared",
  using: "popupTabUsing",
  paused: "popupPaused",
};
const actionLabels = {
  share: "popupShare",
  stop: "popupStop",
  pause: "popupPause",
  resume: "popupResume",
  group: "popupGroup",
  capture: "popupCapture",
  refresh: "popupRefresh",
  more: "popupMore",
  debug: "popupDebugEnable",
};
const menuActions = new Set(["group", "stop"]);
const byId = (id) => document.getElementById(id);
const message = (key, substitutions) => chrome.i18n.getMessage(key, substitutions);
const actions = byId("actions");
const state = byId("state");
const page = byId("page");
const tabStatus = byId("tab-status");
const tabTitle = byId("tab-title");
const origin = byId("origin");
const debugStatus = byId("debug-status");
const notice = byId("notice");
const sharedPages = byId("shared-pages");
const sharedList = byId("shared-list");
const sharedCount = byId("shared-count");
const footer = byId("footer");
const reconnect = byId("reconnect");
const morePanel = byId("more-actions");
const moreBackdrop = byId("more-backdrop");
const buttons = new Map(
  [...actions.querySelectorAll("button[data-action]")].map((button) => [
    button.dataset.action,
    button,
  ]),
);
const more = buttons.get("more");
const rows = new Map();
const numberFormat = new Intl.NumberFormat(chrome.i18n.getUILanguage());
let port;
let snapshot;
let connectionFailed = false;
let pending;
let actionTimer;
let requestId = 0;
let actionNotice;
let nextActions = {};
let menuOpen = false;

function icon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  const use = document.createElementNS(namespace, "use");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function iconLabel(button, label) {
  button.title = label;
  button.setAttribute("aria-label", label);
}

function labelAction(button, action, label = message(actionLabels[action])) {
  if (button.classList.contains("icon-button")) {
    iconLabel(button, label);
  } else {
    button.querySelector("span").textContent = label;
  }
}

function content(iconName, hasText) {
  return hasText ? [icon(iconName), document.createElement("span")] : [icon(iconName)];
}

function makeRowContent(container) {
  container.className = "tab-row";
  const dot = document.createElement("span");
  dot.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "tab-row-text";
  const title = document.createElement("span");
  title.className = "tab-title";
  title.dir = "auto";
  const source = document.createElement("bdi");
  source.className = "secondary";
  text.append(title, source);
  const status = document.createElement("span");
  status.className = "tab-status";
  container.append(dot, text, status);
  return { title, source, dot, status };
}

function labelStatus(node, status) {
  node.dataset.status = status;
  node.textContent = message(tabLabels[status]);
}

function renderMembers(members, current, groupState) {
  const memberIds = new Set(members.map(({ id }) => id));
  for (const [id, row] of rows) {
    if (memberIds.has(id)) continue;
    row.item.remove();
    rows.delete(id);
  }
  for (const member of members) {
    let row = rows.get(member.id);
    if (!row) {
      const item = document.createElement("li");
      item.className = "shared-page";
      item.dataset.tabId = member.id;
      const focus = document.createElement("button");
      focus.type = "button";
      focus.dataset.action = "focus";
      const linkContent = makeRowContent(focus);
      const activeRow = document.createElement("div");
      activeRow.setAttribute("aria-current", "true");
      const currentContent = makeRowContent(activeRow);
      currentContent.dot.className = "current-dot";
      const currentLabel = document.createElement("span");
      currentLabel.className = "visually-hidden";
      currentLabel.textContent = message("popupCurrentTab");
      activeRow.prepend(currentLabel);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-button";
      remove.dataset.action = "remove";
      remove.append(icon("remove"));
      for (const button of [focus, remove]) {
        button.addEventListener("click", () => {
          if (button.isConnected && !button.hidden && !menuOpen)
            send(button.dataset.action, member.id);
        });
      }
      item.append(focus, activeRow, remove);
      row = { item, activeRow, focus, remove, linkContent, currentContent };
      rows.set(member.id, row);
      sharedList.append(item);
    }
    const title = member.title || message("popupUntitled");
    for (const { title: text, source, status } of [row.linkContent, row.currentContent]) {
      text.textContent = title;
      source.textContent = member.origin;
      source.title = member.origin;
      labelStatus(status, member.status || (groupState === "active" ? "shared" : groupState));
    }
    const isCurrent = member.id === current?.id;
    row.activeRow.hidden = !isCurrent;
    row.activeRow.title = title;
    row.focus.hidden = isCurrent;
    iconLabel(row.focus, message("popupFocusNamed", [title]));
    row.remove.hidden = members.length < 2;
    iconLabel(row.remove, message("popupRemoveNamed", [title]));
    for (const button of [row.focus, row.remove]) {
      button.setAttribute("aria-disabled", String(Boolean(pending)));
    }
  }
  sharedCount.textContent = `· ${numberFormat.format(members.length)}`;
  sharedPages.hidden = !members.length;
}

function setMenu(open, restore = false) {
  menuOpen = open;
  morePanel.hidden = !open;
  moreBackdrop.hidden = !open;
  more.setAttribute("aria-expanded", String(open));
  if (open) (menuButtons()[0] || morePanel).focus();
  else if (restore && !more.hidden) more.focus({ preventScroll: true });
}

function render() {
  const focused = document.activeElement;
  const name = snapshot?.state;
  const current = snapshot?.current;
  const members = snapshot?.tabs ?? (snapshot?.shared ? [snapshot.shared] : []);
  const first = members[0];
  const currentMember = members.some((member) => member.id === current?.id);
  const tab = currentMember ? undefined : current;
  const status = snapshot?.desktopStatus;
  const unshared = name === "idle" || name === "error";
  const offline = unshared && status === "offline";
  const unavailable = unshared && status === "unavailable";
  const checking = unshared && status !== "online" && !offline && !unavailable;
  const appearance =
    connectionFailed || offline || unavailable ? "error" : checking ? "checking" : name;
  state.dataset.state = appearance || "checking";
  state.textContent = message(
    offline ? "popupDesktopOffline" : states[appearance] || "popupChecking",
  );

  page.hidden = !tab || tab.id < 0;
  tabTitle.textContent = tab?.title || message("popupUntitled");
  tabTitle.title = tabTitle.textContent;
  origin.textContent = tab?.origin || "";
  origin.title = origin.textContent;
  origin.hidden = !tab?.origin;
  if (tab) labelStatus(tabStatus, tab.status || "unshared");
  renderMembers(members, current, name);

  const debugging =
    currentMember || current?.debug === "releaseFailed" ? current?.debug : undefined;
  const debugLabel = {
    off: "popupDebugOff",
    enabled: "popupDebugEnabled",
    attached: "popupDebugAttached",
    interrupted: "popupDebugInterrupted",
    releaseFailed: "popupDebugReleaseFailed",
  }[debugging];
  debugStatus.hidden = (name !== "active" && debugging !== "releaseFailed") || !debugLabel;
  debugStatus.textContent = debugLabel ? message(debugLabel) : "";
  const detail =
    (actionNotice && message(actionNotice)) ||
    (connectionFailed
      ? message("popupConnectionLost")
      : offline
        ? message("popupDesktopOfflineHint")
        : unavailable
          ? message("popupDesktopUnavailableHint")
          : (typeof snapshot?.error === "string" && message(snapshot.error)) ||
            (snapshot?.captureReady ? message("popupCaptureReady") : "") ||
            (current && !current.available && !currentMember
              ? message("popupPageUnavailable")
              : ""));
  notice.textContent = detail;
  notice.hidden = !detail;

  nextActions = {};
  labelAction(buttons.get("share"), "share", message(first ? "popupAdd" : "popupShare"));
  labelAction(
    buttons.get("stop"),
    "stop",
    message(members.length > 1 ? "popupStopAll" : "popupStop"),
  );
  if (first) {
    nextActions.stop = first.id;
    nextActions.more = first.id;
    if (name === "active") nextActions.pause = first.id;
    if (name === "paused") nextActions.resume = first.id;
    if (snapshot.canGroup) nextActions.group = first.id;
  }
  if (
    current?.available &&
    !currentMember &&
    snapshot?.canAdd !== false &&
    ((unshared && status === "online") || name === "active" || name === "paused")
  ) {
    nextActions.share = current.id;
  }
  if (snapshot?.canCapture && currentMember) nextActions.capture = current.id;
  if ((name === "active" && debugLabel) || debugging === "releaseFailed") {
    nextActions.debug = current.id;
    labelAction(
      buttons.get("debug"),
      "debug",
      message(
        debugging === "releaseFailed"
          ? "popupDebugRetryRelease"
          : debugging === "attached" || debugging === "enabled"
            ? "popupDebugDisable"
            : "popupDebugEnable",
      ),
    );
  }
  buttons.get("capture").dataset.ready = String(Boolean(snapshot?.captureReady));
  if (
    offline ||
    unavailable ||
    (!checking && (name === "error" || (current && !current.available && !currentMember)))
  ) {
    nextActions.refresh = first?.id ?? current?.id ?? -1;
  }

  reconnect.hidden = !connectionFailed;
  for (const [action, button] of buttons) {
    button.hidden = !Object.hasOwn(nextActions, action);
    button.setAttribute("aria-disabled", String(Boolean(pending)));
  }
  if (more.hidden && menuOpen) setMenu(false);
  footer.hidden = !footer.querySelector("button:not([hidden])");
  if (
    focused instanceof HTMLButtonElement &&
    (!focused.isConnected || focused.closest("[hidden]"))
  ) {
    const fallbacks =
      focused === buttons.get("pause")
        ? ["resume"]
        : focused === buttons.get("resume")
          ? ["pause"]
          : [];
    const safeAction = [...fallbacks, "share", "pause", "resume", "capture", "more", "refresh"]
      .map((action) => buttons.get(action))
      .find((button) => !button.closest("[hidden]"));
    (safeAction || (!reconnect.hidden && reconnect) || state).focus({ preventScroll: true });
  }
}

function clearPending() {
  clearTimeout(actionTimer);
  pending = undefined;
}

function lostConnection(owner) {
  if (port !== owner) return;
  if (pending) actionNotice = "popupActionUnknown";
  clearPending();
  port = undefined;
  snapshot = undefined;
  connectionFailed = true;
  render();
}

function connect() {
  connectionFailed = false;
  actionNotice = undefined;
  try {
    const owner = chrome.runtime.connect({ name: "sharing-popup" });
    port = owner;
    owner.onMessage.addListener((value) => {
      if (port !== owner) return;
      if (value?.type === "action-result") {
        if (!pending || pending.owner !== owner || pending.id !== value.id) return;
        actionNotice = value.error;
        clearPending();
      } else {
        if (!Object.hasOwn(states, value?.state)) return;
        snapshot = value;
      }
      render();
    });
    owner.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      lostConnection(owner);
    });
  } catch {
    connectionFailed = true;
  }
  render();
}

function send(action, tabId) {
  if (!port || pending) return;
  const owner = port;
  const request = { owner, id: ++requestId };
  pending = request;
  actionNotice = undefined;
  render();
  // No replay: after a timeout the displayed share state can still change independently.
  actionTimer = setTimeout(() => {
    if (pending !== request) return;
    actionNotice = "popupActionUnknown";
    clearPending();
    render();
  }, 8000);
  try {
    owner.postMessage({
      id: request.id,
      action,
      tabId,
      ...(action === "debug-on" && { debugBinding: snapshot?.current?.debugBinding }),
    });
  } catch {
    lostConnection(owner);
  }
}

function menuButtons() {
  return [...morePanel.querySelectorAll("button:not([hidden])")];
}

more.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (pending) return;
  event.preventDefault();
  setMenu(true);
  if (event.key === "ArrowUp") menuButtons().at(-1)?.focus();
});
morePanel.addEventListener("keydown", (event) => {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = menuButtons();
  const index = items.indexOf(document.activeElement);
  const step = event.key === "ArrowUp" ? -1 : 1;
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : index < 0
          ? step > 0
            ? 0
            : items.length - 1
          : (index + step + items.length) % items.length;
  event.preventDefault();
  items[next]?.focus();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !menuOpen) return;
  event.preventDefault();
  event.stopPropagation();
  setMenu(false, true);
});
function outsideMenu(target) {
  return menuOpen && !more.contains(target) && !morePanel.contains(target);
}
// Keep the overlay in place until the click finishes; pointerdown must not move focus.
document.addEventListener(
  "pointerdown",
  (event) => {
    if (outsideMenu(event.target)) event.preventDefault();
  },
  true,
);
document.addEventListener(
  "click",
  (event) => {
    if (!outsideMenu(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    setMenu(false, true);
  },
  true,
);
document.addEventListener("focusin", ({ target }) => {
  if (menuOpen && target !== more && !morePanel.contains(target)) setMenu(false);
});

document.documentElement.lang = chrome.i18n.getUILanguage();
document.documentElement.dir = message("@@bidi_dir") || "ltr";
document.title = message("extensionName");
byId("tab-label").textContent = message("popupCurrentTab");
byId("shared-label").textContent = message("popupSharedTabs");
reconnect.append(icon("refresh"), message("popupRefresh"));
reconnect.addEventListener("click", connect);
for (const [action, button] of buttons) {
  button.append(...content(action, !button.classList.contains("icon-button")));
  labelAction(button, action);
  button.addEventListener("click", () => {
    if (!Object.hasOwn(nextActions, action) || pending) return;
    if (action === "more") setMenu(!menuOpen, menuOpen);
    else {
      if (menuActions.has(action)) setMenu(false, true);
      const request =
        action === "debug"
          ? snapshot.current.debug === "releaseFailed"
            ? "debug-retry-release"
            : ["enabled", "attached"].includes(snapshot.current.debug)
              ? "debug-off"
              : "debug-on"
          : action;
      send(request, nextActions[action]);
    }
  });
}
connect();
