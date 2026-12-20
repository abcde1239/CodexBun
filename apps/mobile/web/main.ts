import { isSnapshot, type Snapshot, type View } from "@codexbun/mobile-protocol";
import { turnStatusMessages, webLocale as locale } from "./messages.ts";

const byId = (id: string) => document.getElementById(id)!;
const form = document.querySelector("form")!;
const input = document.querySelector("input")!;
const card = document.querySelector("article")!;
const leave = byId("leave");
const connection = byId("connection");
document.documentElement.lang = locale;
document.title = `${turnStatusMessages.title} · CodexBun`;
for (const key of [
  "title",
  "mode",
  "intro",
  "credential",
  "connect",
  "hint",
  "updated",
  "seen",
  "leave",
] as const) {
  const element = document.querySelector<HTMLElement>(`[data-copy="${key}"]`);
  if (element) updateText(element, turnStatusMessages[key]);
}
let last: Snapshot | undefined;
let credential = "";
let current: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
function updateText(element: HTMLElement, text: string) {
  if (element.textContent !== text) element.textContent = text;
}
function finishConnecting() {
  if (!card.hasAttribute("aria-busy")) return;
  card.removeAttribute("aria-busy");
  card.removeAttribute("aria-hidden");
  card.hidden = !last;
}
function cancelRefresh() {
  clearTimeout(timer);
  const pending = current;
  current = undefined;
  pending?.abort();
}
function showOffline() {
  cancelRefresh();
  if (!credential) return;
  finishConnecting();
  updateText(connection, turnStatusMessages.offline);
}
function stop(message: string) {
  last = undefined;
  credential = "";
  cancelRefresh();
  finishConnecting();
  form.hidden = false;
  leave.hidden = card.hidden = true;
  card.querySelectorAll("[id]").forEach((el) => (el.textContent = ""));
  updateText(connection, message);
  input.focus();
}
async function refresh() {
  if (document.hidden) return;
  if (!navigator.onLine) {
    showOffline();
    return;
  }
  cancelRefresh();
  if (!credential) return;
  const ctrl = (current = new AbortController());
  const timeout = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch("/api/status", {
      headers: { Authorization: `Bearer ${credential}` },
      signal: ctrl.signal,
      cache: "no-store",
      redirect: "error",
    });
    if (current !== ctrl) return;
    if (res.status === 403) {
      stop(turnStatusMessages.accessRevoked);
      return;
    }
    if (!res.ok) throw new Error();
    const view: View = await res.json();
    if (current !== ctrl) return;
    const s = view.snapshot;
    if (s === null) {
      if (last) {
        updateText(connection, turnStatusMessages.waitingForHostWithSnapshot);
        return;
      }
      card.hidden = true;
      updateText(connection, turnStatusMessages.waitingForShare);
      return;
    }
    if (!isSnapshot(s) || typeof view.lastSeenAt !== "number") throw new Error();
    if (last && s.shareId !== last.shareId) {
      stop(turnStatusMessages.shareChanged);
      return;
    }
    if (last && s.revision < last.revision) {
      updateText(connection, turnStatusMessages.waitingForSyncWithSnapshot);
      return;
    }
    last = s;
    updateText(
      connection,
      view.online ? turnStatusMessages.hostOnline : turnStatusMessages.hostOfflineWithSnapshot,
    );
    updateText(byId("device"), s.device);
    updateText(byId("task"), s.task);
    updateText(byId("state"), turnStatusMessages.states[s.state]);
    updateText(byId("updated"), new Date(s.updatedAt).toLocaleString(locale));
    updateText(byId("seen"), new Date(view.lastSeenAt).toLocaleString(locale));
    card.hidden = false;
  } catch {
    if (current === ctrl)
      updateText(
        connection,
        !last ? turnStatusMessages.retryingConnection : turnStatusMessages.relayOfflineWithSnapshot,
      );
  } finally {
    clearTimeout(timeout);
    if (current === ctrl) {
      current = undefined;
      finishConnecting();
      if (credential && !document.hidden && navigator.onLine) timer = setTimeout(refresh, 2000);
    }
  }
}
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!window.isSecureContext) {
    updateText(connection, turnStatusMessages.secureContextRequired);
    return;
  }
  credential = input.value.trim();
  input.value = "";
  if (!credential) return;
  form.hidden = true;
  leave.hidden = false;
  leave.focus();
  card.hidden = false;
  card.setAttribute("aria-busy", "true");
  card.setAttribute("aria-hidden", "true");
  updateText(connection, turnStatusMessages.connecting);
  void refresh();
});
leave.addEventListener("click", () => stop(turnStatusMessages.disconnected));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
  else cancelRefresh();
});
window.addEventListener("online", refresh);
window.addEventListener("offline", showOffline);
