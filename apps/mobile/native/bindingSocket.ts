import { computerApprovalRequestHeaders } from "@codexbun/mobile-protocol/computerApproval";
import { validAlias } from "@codexbun/mobile-protocol";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";
import type { Binding } from "@codexbun/mobile-protocol/pairing";

// React Native supports handshake headers. The DOM constructor in Expo's types omits them.
export type NativeSocketConstructor = new (
  url: string,
  protocols: null,
  options: { headers: Record<string, string> },
) => WebSocket;
export function bindingSocket(
  b: Binding,
  path: string,
  NativeSocket = WebSocket as unknown as NativeSocketConstructor,
  heartbeat = false,
) {
  return new NativeSocket(b.origin.replace(/^https:/, "wss:") + path, null, {
    headers: {
      Authorization: "Bearer " + b.token,
      [protocolHeader]: protocolRange,
      ...(path.startsWith("/v1/threads/") && computerApprovalRequestHeaders),
      ...(heartbeat && { "X-CodexBun-Heartbeat": "1" }),
    },
  });
}
export function watchHost(b: Binding, connected: (host: string) => void, disconnected: () => void) {
  const socket = bindingSocket(b, "/v1/host/live");
  let watching = true;
  const timer = setTimeout(() => socket.close(), 12000);
  socket.onmessage = (event) => {
    if (!watching) return;
    try {
      const { host } = JSON.parse(String(event.data));
      if (!validAlias(host)) throw Error();
      clearTimeout(timer);
      connected(host);
    } catch {
      socket.close();
    }
  };
  socket.onclose = () => {
    clearTimeout(timer);
    if (watching) disconnected();
  };
  return () => {
    watching = false;
    clearTimeout(timer);
    socket.close();
  };
}
