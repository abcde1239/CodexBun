import { it, expect, vi } from "vite-plus/test";
import { watchHost } from "../../src/infrastructure/relay/bindingSocket.ts";

it("connects to the bound host over WSS and leaves reconnection to the foreground owner", () => {
  vi.useFakeTimers();
  class Socket {
    constructor(
      readonly url: string,
      _protocol: null,
      readonly options: object,
    ) {
      sockets.push(this);
    }
    close = vi.fn();
    onmessage = (_event: { data: string }) => {};
    onclose = () => {};
  }
  const sockets: Socket[] = [];
  vi.stubGlobal("WebSocket", Socket);
  try {
    const connected = vi.fn(),
      disconnected = vi.fn();
    const stop = watchHost(
      { origin: "https://[fd00::5]:8443", token: "example" },
      connected,
      disconnected,
    );
    const socket = sockets[0];
    expect(socket.url).toBe("wss://[fd00::5]:8443/v1/host/live");
    expect(socket.options).toEqual({
      headers: {
        Authorization: "Bearer example",
        Origin: "https://[fd00::5]:8443",
        "X-CodexBun-Protocol": "1-2",
      },
    });
    socket.onmessage({ data: JSON.stringify({ host: "电脑" }) });
    expect(connected).toHaveBeenCalledWith("电脑");
    vi.advanceTimersByTime(60000);
    expect(socket.close).not.toHaveBeenCalled();
    socket.onclose();
    expect(disconnected).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60000);
    expect(sockets).toHaveLength(1);
    stop();
    socket.onclose();
    expect(disconnected).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
