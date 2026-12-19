import { computerApprovalRequestHeaders } from "@codexbun/mobile-protocol/computerApproval";
import { validAlias } from "@codexbun/mobile-protocol";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { lanPinFor, lanSocket } from "./relayTransport";

// React Native supports handshake headers. The DOM constructor in Expo's types omits them.
export type NativeSocketConstructor = new (
  url: string,
  protocols: null,
  options: { headers: Record<string, string> },
) => WebSocket;
export function bindingSocket(
  b: Binding,
  path: string,
  NativeSocket?: NativeSocketConstructor,
  heartbeat = false,
) {
  const pin = lanPinFor(b);
  const url = b.origin.replace(/^https:/, "wss:") + path;
  const headers = {
    Authorization: "Bearer " + b.token,
    // Match the relay's bound HTTPS origin, including an explicit non-default port.
    Origin: b.origin,
    [protocolHeader]: protocolRange,
    ...(path.startsWith("/v1/threads/") && computerApprovalRequestHeaders),
    ...(heartbeat && { "X-CodexBun-Heartbeat": "1" }),
  };
  if (pin) return lanSocket(url, headers, pin);
  const Socket = NativeSocket ?? (WebSocket as unknown as NativeSocketConstructor);
  return new Socket(url, null, { headers });
}
export function watchHost(b: Binding, connected: (host: string) => void, disconnected: () => void) {
  const socket = bindingSocket(b, "/v1/host/live");
  let watching = true;
  const timer = setTimeout(() => end(true, true), 12000);
  function end(notify: boolean, close: boolean) {
    if (!watching) return;
    watching = false;
    clearTimeout(timer);
    if (close) socket.close();
    if (notify) disconnected();
  }
  socket.onmessage = (event) => {
    if (!watching) return;
    try {
      const { host } = JSON.parse(String(event.data));
      if (!validAlias(host)) throw Error();
      clearTimeout(timer);
      connected(host);
    } catch {
      end(true, true);
    }
  };
  socket.onerror = () => end(true, true);
  socket.onclose = () => end(true, false);
  return () => end(false, true);
}
