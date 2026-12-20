import { jitter } from "../../infrastructure/relay/retry";
import { isProgress, type Progress, type ChatOptions } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import {
  bindingSocket,
  type NativeSocketConstructor,
} from "../../infrastructure/relay/bindingSocket";
import { replyMessages } from "../../shared/messages/reply";

// The only frame that may submit is consumed once. Every subsequent connection is a watch.
export function followReply(
  b: Binding,
  id: string,
  op: string,
  initial: string | { text: string; options: ChatOptions } | undefined,
  received: (p: Progress) => void,
  notice: (s: string) => void,
  NativeSocket?: NativeSocketConstructor,
  recoverRoute?: () => Promise<void>,
  readReceipt?: () => Promise<Progress>,
) {
  let live = true,
    done = false,
    socket: WebSocket | undefined,
    delay = 500,
    text = initial;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Pending frames are complete snapshots. Only the latest one needs to be painted.
  let paintTimer: ReturnType<typeof setTimeout> | undefined;
  let latest: Progress | undefined;
  let lastPaint = -Infinity;
  let routeChecked = false;
  let lastRouteCheck = -Infinity;
  function cancelPaint() {
    clearTimeout(paintTimer);
    paintTimer = undefined;
    latest = undefined;
  }
  function paint() {
    const snapshot = latest;
    cancelPaint();
    if (snapshot) {
      lastPaint = performance.now();
      received(snapshot);
    }
  }
  // HTTP is a fallback transport, not a new operation. A live snapshot supersedes
  // every outstanding read, even if that read resolves after the socket recovers.
  let epoch = 0;
  let polling = false;
  let unknown = false;
  let pollDelay = 2000;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  function stopFallback() {
    epoch++;
    polling = false;
    unknown = false;
    pollDelay = 2000;
    clearTimeout(pollTimer);
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  function reconnect() {
    if (!live || done || socket || retryTimer !== undefined) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      connect();
    }, jitter(delay));
    delay = Math.min(delay * 2, 8000);
  }
  function fallback(unconfirmed?: Progress) {
    socket = undefined;
    clearTimeout(timer);
    if (unconfirmed) {
      paint();
      if (!unknown) received(unconfirmed);
      unknown = true;
    }
    if (!unknown) reconnect();
    if (polling) return;
    polling = true;
    if (unknown) pollTimer = setTimeout(pollReceipt, jitter(pollDelay));
    else void pollReceipt();
  }
  async function pollReceipt() {
    if (!live || done || !readReceipt) return;
    const version = epoch;
    try {
      const snapshot = await readReceipt();
      if (version !== epoch) return;
      if (snapshot.status === "unknown") {
        if (!unknown) received(snapshot);
        unknown = true;
        pollDelay = Math.min(30000, pollDelay * 2);
      } else if (snapshot.status === "pending") {
        unknown = false;
        received(snapshot);
        pollDelay = 2000;
        reconnect();
      } else {
        done = true;
        stopFallback();
        clearTimeout(timer);
        socket?.close();
        received(snapshot);
        return;
      }
    } catch {
      if (version !== epoch) return;
      notice(replyMessages.recoveringUnreadableReceipt);
      if (recoverRoute && performance.now() - lastRouteCheck > 30000) {
        lastRouteCheck = performance.now();
        await recoverRoute().catch(() => {});
      }
      pollDelay = Math.min(pollDelay * 2, 8000);
    }
    if (version === epoch) pollTimer = setTimeout(pollReceipt, jitter(pollDelay));
  }
  const connect = () => {
    if (!live || done) return;
    let ws: WebSocket;
    try {
      ws = bindingSocket(b, `/v1/threads/${id}/live`, NativeSocket, true);
    } catch {
      if (text !== undefined) {
        done = true;
        received({ status: "failed", reply: "" });
        notice(replyMessages.notSentDisconnected);
      } else if (readReceipt) {
        fallback();
      } else {
        notice(replyMessages.recoveringDisconnectedReceipt);
        timer = setTimeout(connect, jitter(delay));
        delay = Math.min(delay * 2, 8000);
      }
      return;
    }
    let heartbeat = false;
    socket = ws;
    // Native transports may never deliver close after a timeout or a failed send.
    // Retire the socket before requesting close; even synchronous callbacks are stale.
    const retire = () => {
      if (!live || done || socket !== ws) return;
      disconnected(1006);
      try {
        ws.close();
      } catch {
        // Recovery already owns the receipt.
      }
    };
    timer = setTimeout(retire, 12000);
    ws.onopen = () => {
      if (!live || done || socket !== ws) return;
      clearTimeout(timer);
      // A proxy can accept the handshake while the desktop never acknowledges the operation.
      timer = setTimeout(retire, 20000);
      const frame =
        text === undefined
          ? { type: "watch", op }
          : { type: "send", op, ...(typeof text === "string" ? { text } : text) };
      text = undefined;
      try {
        ws.send(JSON.stringify(frame));
      } catch {
        retire();
      }
    };
    ws.onmessage = (e) => {
      if (!live || done || socket !== ws) return;
      clearTimeout(timer);
      let p: unknown;
      try {
        p = JSON.parse(String(e.data));
      } catch {
        p = null;
      }
      if (p === "heartbeat" && heartbeat) {
        timer = setTimeout(retire, 75000);
        return;
      }
      if (!isProgress(p)) {
        if (!readReceipt) {
          done = true;
          cancelPaint();
          notice(replyMessages.invalidReply);
          ws.close();
        } else retire();
        return;
      }
      if (p.status === "unknown" && readReceipt) {
        fallback(p);
        ws.close();
        return;
      }
      if (polling) stopFallback();
      delay = 500;
      routeChecked = false;
      done = p.status !== "pending";
      if ("heartbeat" in p && p.heartbeat === true) heartbeat = true;
      if (!done) timer = setTimeout(retire, heartbeat ? 75000 : 120000);
      latest = p;
      const wait = 50 - (performance.now() - lastPaint);
      if (done || wait <= 0) paint();
      else if (paintTimer === undefined) paintTimer = setTimeout(paint, wait);
      if (done) {
        socket = undefined;
        ws.close();
      }
    };
    ws.onerror = () => {
      if (!live || done || socket !== ws) return;
      // Native bridges can report error immediately before a policy close (1008).
      // Give that close priority without depending on it for recovery.
      clearTimeout(timer);
      timer = setTimeout(retire, 50);
    };
    ws.onclose = (e) => disconnected(e.code);
    function disconnected(code: number) {
      if (!live || done || socket !== ws) return;
      socket = undefined;
      clearTimeout(timer);
      paint();
      lastPaint = -Infinity;
      if (text !== undefined) {
        done = true;
        received({ status: "failed", reply: "" });
        notice(replyMessages.notSentDisconnected);
        return;
      }
      if (readReceipt) {
        fallback();
        return;
      }
      // A restarted relay can lose the opaque route while the desktop turn is still live.
      if (
        recoverRoute &&
        !routeChecked &&
        (code === 1008 || performance.now() - lastRouteCheck > 30000)
      ) {
        routeChecked = true;
        lastRouteCheck = performance.now();
        notice(replyMessages.checkingSharing);
        void recoverRoute().then(
          () => {
            if (live) timer = setTimeout(connect, jitter(delay));
          },
          () => {
            if (!live) return;
            notice(replyMessages.sharingUnconfirmed);
            if (code !== 1008) {
              routeChecked = false;
              timer = setTimeout(connect, jitter(delay));
              delay = Math.min(delay * 2, 8000);
            }
          },
        );
        return;
      }
      if (code === 1008) {
        notice(replyMessages.replyUntrackable);
        return;
      }
      notice(replyMessages.recoveringInterruptedStream);
      timer = setTimeout(connect, jitter(delay));
      delay = Math.min(delay * 2, 8000);
    }
  };
  connect();
  return () => {
    live = false;
    stopFallback();
    clearTimeout(timer);
    cancelPaint();
    socket?.close();
  };
}
