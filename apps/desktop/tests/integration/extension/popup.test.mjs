import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, test, vi } from "vite-plus/test";

const read = (path) =>
  readFileSync(new URL(`../../../../chromium-extension/${path}`, import.meta.url), "utf8");
const members = [
  { id: 1, title: "Release checklist", origin: "https://release.example", available: true },
  { id: 2, title: "Review notes", origin: "https://review.example", available: true },
];
const messages = JSON.parse(read("_locales/en/messages.json"));
let window;
afterEach(() => {
  window?.close();
  vi.useRealTimers();
});

function fixture() {
  ({ window } = new JSDOM(read("popup.html"), { runScripts: "outside-only" }));
  const { document } = window;
  const connections = [];
  const post = vi.fn();
  window.chrome = {
    i18n: {
      getUILanguage: () => "en",
      getMessage(key, substitutions = []) {
        const { message = "", placeholders = {} } = messages[key] ?? {};
        return message.replace(
          /\$(\w+)\$/g,
          (_match, name) =>
            substitutions[Number(placeholders[name.toLowerCase()]?.content.slice(1)) - 1] ?? "",
        );
      },
    },
    runtime: {
      connect: () => {
        const connection = {};
        connections.push(connection);
        return {
          onMessage: {
            addListener: (listener) => {
              connection.receive = listener;
            },
          },
          onDisconnect: {
            addListener: (listener) => {
              connection.disconnect = listener;
            },
          },
          postMessage: post,
        };
      },
    },
  };
  if (vi.isFakeTimers()) {
    window.setTimeout = setTimeout;
    window.clearTimeout = clearTimeout;
  }
  window.eval(read("popup.mjs"));
  const snapshot = (
    state = "active",
    desktopStatus = "online",
    current = members[0],
    tabs = members,
  ) =>
    connections.at(-1).receive({
      state,
      desktopStatus,
      current,
      ...(state === "active" || state === "paused" ? { tabs } : {}),
      canCapture: state === "active",
      canGroup: true,
    });
  snapshot();
  const action = (name) => document.querySelector(`button[data-action="${name}"]`);
  const namedButton = (name) =>
    [...document.querySelectorAll("button")].find(
      (button) => (button.getAttribute("aria-label") || button.textContent.trim()) === name,
    );
  const acknowledge = (id = post.mock.lastCall[0].id, error) =>
    connections.at(-1).receive({ type: "action-result", id, error });
  return { document, action, namedButton, post, snapshot, acknowledge, connections };
}

test("shared tab title only locates the tab and the named remove icon only unshares it", () => {
  const { document, namedButton, post, acknowledge } = fixture();
  const locate = namedButton("Go to Review notes");
  const remove = namedButton("Remove Review notes from sharing");
  expect(locate).toBeDefined();
  expect(remove).toBeDefined();
  expect(locate.textContent.trim()).toContain("Review notes");
  expect(remove.getAttribute("aria-label")).toBe("Remove Review notes from sharing");
  expect(document.getElementById("shared-list").contains(locate)).toBe(true);
  locate.click();
  expect(post.mock.calls).toEqual([[{ id: 1, action: "focus", tabId: 2 }]]);
  acknowledge();
  remove.click();
  expect(post.mock.calls).toEqual([
    [{ id: 1, action: "focus", tabId: 2 }],
    [{ id: 2, action: "remove", tabId: 2 }],
  ]);
});

test("a pending action rejects repeated clicks and a paused share offers no capture", () => {
  const { action, namedButton, post, snapshot, acknowledge } = fixture();
  const pause = action("pause");
  const capture = action("capture");
  expect(capture.hidden).toBe(false);
  expect(pause.getAttribute("aria-label")).toBe(messages.popupPause.message);
  expect(capture.getAttribute("aria-label")).toBe(messages.popupCapture.message);
  pause.click();
  expect(pause.getAttribute("aria-disabled")).toBe("true");
  pause.click();
  namedButton("Remove Review notes from sharing").click();
  expect(post.mock.calls).toEqual([[{ id: 1, action: "pause", tabId: 1 }]]);
  snapshot("paused");
  expect(capture.hidden).toBe(true);
  expect(action("resume").hidden).toBe(false);
  action("resume").click();
  expect(post).toHaveBeenCalledTimes(1);
  acknowledge(999);
  action("resume").click();
  expect(post).toHaveBeenCalledTimes(1);
  acknowledge();
  action("resume").click();
  expect(post.mock.calls.at(-1)).toEqual([{ id: 2, action: "resume", tabId: 1 }]);
});

test("More restores focus on Escape and dismisses an outside click without unsharing", () => {
  const { document, action, namedButton, post } = fixture();
  const more = action("more");
  expect(more.getAttribute("aria-label")).toMatch(/\S/);
  const panel = document.getElementById(more.getAttribute("aria-controls"));
  expect(panel.hidden).toBe(true);
  more.focus();
  more.click();
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(panel.hidden).toBe(false);
  expect(document.activeElement).toBe(action("group"));
  action("group").dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  );
  expect(document.activeElement).toBe(action("stop"));
  action("stop").dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(panel.hidden).toBe(true);
  expect(document.activeElement).toBe(more);
  expect(post).not.toHaveBeenCalled();

  const remove = namedButton("Remove Review notes from sharing");
  const clickRemove = () => {
    remove.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    remove.click();
  };

  more.click();
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(panel.hidden).toBe(false);

  clickRemove();
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(panel.hidden).toBe(true);
  expect(post).not.toHaveBeenCalled();

  clickRemove();
  expect(post.mock.calls).toEqual([[{ id: 1, action: "remove", tabId: 2 }]]);
});

test("desktop offline offers refresh and desktop online still requires an explicit share", () => {
  const { document, action, post, snapshot, acknowledge } = fixture();
  const label = document.getElementById("state");
  snapshot("idle", "checking");
  expect(label.textContent).toBe(messages.popupChecking.message);
  expect(action("share").hidden).toBe(true);
  snapshot("idle", "offline");
  expect(label.textContent).toBe(messages.popupDesktopOffline.message);
  expect(action("share").hidden).toBe(true);
  snapshot("idle", "unavailable");
  expect(label.textContent).toBe(messages.popupError.message);
  expect(action("share").hidden).toBe(true);
  action("refresh").click();
  expect(post.mock.calls).toEqual([[{ id: 1, action: "refresh", tabId: 1 }]]);
  snapshot("idle", "online");
  expect(label.textContent).toBe(messages.popupIdle.message);
  expect(action("share").hidden).toBe(false);
  expect(post).toHaveBeenCalledTimes(1);
  acknowledge();
  action("share").click();
  expect(post.mock.calls.at(-1)).toEqual([{ id: 2, action: "share", tabId: 1 }]);
});

test("the current page and shared rows report their own states and clear on disconnect", () => {
  const { document, snapshot } = fixture();
  const current = { ...members[0], id: 3, status: "unshared" };
  const tabs = [
    { ...members[0], status: "using" },
    { ...members[1], status: "shared" },
  ];
  const rows = () =>
    [...document.querySelectorAll(".tab-row:not([hidden]) .tab-status")].map(
      (node) => node.textContent,
    );
  snapshot("active", "online", current, tabs);
  expect(document.querySelector("#tab-status").textContent).toBe("Not shared");
  expect(rows()).toEqual(["CodexBun is using this page", "Shared"]);
  snapshot("paused", "online", current, members);
  expect(rows()).toEqual(["Paused", "Paused"]);
  snapshot("idle", "offline", current);
  expect(rows()).toEqual([]);
  expect(document.querySelector("#tab-status").textContent).toBe("Not shared");
});

test("times out without replay and ignores late results from this connection and a closed one", () => {
  vi.useFakeTimers();
  const { document, action, post, snapshot, acknowledge, connections } = fixture();
  const notice = document.getElementById("notice");
  const pause = action("pause");
  pause.click();
  vi.advanceTimersByTime(8000);
  expect(notice.textContent).toBe(messages.popupActionUnknown.message);
  expect(post).toHaveBeenCalledTimes(1);
  snapshot();
  expect(notice.textContent).toBe(messages.popupActionUnknown.message);
  pause.click();
  acknowledge(1, "popupActionFailed");
  expect(pause.getAttribute("aria-disabled")).toBe("true");
  const [closed] = connections;
  closed.disconnect();
  document.getElementById("reconnect").click();
  snapshot();
  pause.click();
  closed.receive({ type: "action-result", id: 3, error: "popupActionFailed" });
  expect(pause.getAttribute("aria-disabled")).toBe("true");
  expect(notice.hidden).toBe(true);
  acknowledge(3);
  expect(pause.getAttribute("aria-disabled")).toBe("false");
  expect(post).toHaveBeenCalledTimes(3);
});

test("a localized action failure survives subsequent sharing broadcasts", () => {
  const { document, action, snapshot, acknowledge } = fixture();
  const current = { ...members[1], id: 3 };
  const remaining = [members[0]];
  snapshot("active", "online", current, remaining);
  action("share").click();
  acknowledge(undefined, "unsupportedTitle");
  snapshot("active", "online", current, remaining);
  const notice = document.getElementById("notice");
  expect(notice.textContent).toBe(messages.unsupportedTitle.message);
  expect(document.querySelectorAll(".shared-page")).toHaveLength(1);
  action("share").click();
  expect(notice.hidden).toBe(true);
});
