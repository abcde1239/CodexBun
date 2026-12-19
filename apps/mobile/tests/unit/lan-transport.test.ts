import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Event = { id: number; type: string; [key: string]: unknown };
const fixture = vi.hoisted(() => {
  let dispatch: ((event: Event) => void) | undefined;
  const remove = vi.fn(() => {
    dispatch = undefined;
  });
  const native = {
    addListener: vi.fn((_: string, listener: (event: Event) => void) => {
      dispatch = listener;
      return { remove };
    }),
    cancelRequest: vi.fn(),
    closeSocket: vi.fn(),
    startRequest: vi.fn((..._args: unknown[]) => true),
    startSocket: vi.fn((..._args: unknown[]) => true),
    sendText: vi.fn(() => true),
  };
  return { available: true, native, remove, emit: (event: Event) => dispatch?.(event) };
});
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "CodexBunLan" && fixture.available ? fixture.native : null,
}));

const https = "https://192.168.2.3:443/v1/phone";
const wss = "wss://192.168.2.3:443/v1/live";
const pin = "abcd".repeat(16);
const idAt = (start: typeof fixture.native.startRequest, n = 0) => start.mock.calls[n][0] as number;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fixture.available = true;
});
afterEach(() => vi.unstubAllGlobals());

it("is importable without the native module and never uses global transports", async () => {
  fixture.available = false;
  const fetch = vi.fn();
  const socket = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("WebSocket", socket);
  const { lanAvailable, lanFetch, lanSocket } = await import("../../src/platform/lan/bridge.js");
  expect(lanAvailable()).toBe(false);
  await expect(lanFetch(https, {}, pin)).rejects.toThrow("LAN transport failed");
  expect(() => lanSocket(wss, {}, pin)).toThrow("LAN transport failed");
  expect(fetch).not.toHaveBeenCalled();
  expect(socket).not.toHaveBeenCalled();
  expect(fixture.native.addListener).not.toHaveBeenCalled();
});

describe("LAN target boundary (JS preflight)", () => {
  it.each([
    "https://192.168.2.3/v1/phone",
    "https://localhost:443/v1/phone",
    "https://127.0.0.1:443/",
    "https://169.254.1.2:443/",
    "https://8.8.8.8:443/",
    "https://172.15.1.2:443/",
    "https://172.32.1.2:443/",
    "https://192.168.02.3:443/",
    "https://192.168.2.256:443/",
    "https://192.168.2.3:65536/",
    "https://192.168.2.3:0/",
    "https://192.168.2.3:443@8.8.8.8/",
    "https://192.168.2.3:443/#fragment",
    "https://192.168.2.3:443\\@8.8.8.8/",
    "http://192.168.2.3:443/",
  ])("rejects %s before Expo", async (url) => {
    const { lanFetch } = await import("../../src/platform/lan/bridge.js");
    await expect(lanFetch(url, {}, pin)).rejects.toThrow("LAN transport failed");
    expect(fixture.native.startRequest).not.toHaveBeenCalled();
  });

  it.each(["a".repeat(63), "a".repeat(64) + "\n", pin.toUpperCase(), "z".repeat(64)])(
    "rejects noncanonical pins before Expo for both transports",
    async (bad) => {
      const { lanFetch, lanSocket } = await import("../../src/platform/lan/bridge.js");
      await expect(lanFetch(https, {}, bad)).rejects.toThrow("LAN transport failed");
      expect(() => lanSocket(wss, {}, bad)).toThrow("LAN transport failed");
      expect(fixture.native.startRequest).not.toHaveBeenCalled();
      expect(fixture.native.startSocket).not.toHaveBeenCalled();
    },
  );
});

it("preserves an explicit default port, pin, headers, body, response status, and response headers", async () => {
  const { lanAvailable, lanFetch } = await import("../../src/platform/lan/bridge.js");
  expect(lanAvailable()).toBe(true);
  const pending = lanFetch(
    https,
    {
      method: "post",
      body: '{"code":"test"}',
      headers: new Headers({ Authorization: "test-only" }),
    },
    pin,
  );
  const id = idAt(fixture.native.startRequest);
  expect(fixture.native.startRequest).toHaveBeenCalledExactlyOnceWith(
    id,
    https,
    pin,
    "POST",
    { authorization: "test-only" },
    '{"code":"test"}',
  );
  fixture.emit({
    id,
    type: "response",
    status: 503,
    headers: [["Retry-After", "0"]],
    body: '{"wait":true}',
  });
  const result = await pending;
  expect(result).toBeInstanceOf(Response);
  expect(result.status).toBe(503);
  expect(result.headers.get("retry-after")).toBe("0");
  expect(await result.json()).toEqual({ wait: true });
  expect(fixture.remove).toHaveBeenCalledOnce();
});

it("aborts only its own native call, ignores a late result, and preserves other requests", async () => {
  const { lanFetch } = await import("../../src/platform/lan/bridge.js");
  const abort = new AbortController();
  const canceled = lanFetch(https, { signal: abort.signal }, pin);
  const active = lanFetch("https://172.31.1.1:65535/", {}, pin);
  const a = idAt(fixture.native.startRequest, 0);
  const b = idAt(fixture.native.startRequest, 1);
  expect(a).not.toBe(b);
  expect(fixture.native.addListener).toHaveBeenCalledOnce();
  abort.abort();
  await expect(canceled).rejects.toMatchObject({ name: "AbortError" });
  expect(fixture.native.cancelRequest).toHaveBeenCalledExactlyOnceWith(a);
  fixture.emit({ id: a, type: "error" });
  expect(fixture.remove).not.toHaveBeenCalled();
  fixture.emit({ id: b, type: "response", status: 204, headers: [], body: "" });
  expect((await active).body).toBeNull();
  expect(fixture.remove).toHaveBeenCalledOnce();
  await expect(lanFetch(https, { signal: abort.signal }, pin)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fixture.native.startRequest).toHaveBeenCalledTimes(2);
});

it("rejects unsupported bodies and sanitizes native exceptions", async () => {
  const { lanFetch, lanSocket } = await import("../../src/platform/lan/bridge.js");
  await expect(lanFetch(https, { body: new Blob() }, pin)).rejects.toThrow("LAN transport failed");
  expect(fixture.native.startRequest).not.toHaveBeenCalled();
  fixture.native.startRequest.mockImplementationOnce(() => {
    throw Error("private native details");
  });
  fixture.native.startSocket.mockImplementationOnce(() => {
    throw Error("private native details");
  });
  await expect(lanFetch(https, {}, pin)).rejects.toThrow(/^LAN transport failed$/);
  expect(() => lanSocket(wss, {}, pin)).toThrow(/^LAN transport failed$/);
  expect(fixture.remove).toHaveBeenCalledTimes(2);
});

it("routes socket events by ID, supports text send, and settles close once despite listener errors", async () => {
  const { lanSocket } = await import("../../src/platform/lan/bridge.js");
  const socket = lanSocket(wss, { Origin: https }, pin);
  const sid = idAt(fixture.native.startSocket);
  expect(fixture.native.startSocket).toHaveBeenCalledExactlyOnceWith(sid, wss, pin, {
    Origin: https,
  });
  expect(socket.readyState).toBe(socket.CONNECTING);
  expect(() => socket.send("before open")).toThrow("LAN socket is connecting");
  const once = vi.fn();
  const removed = vi.fn();
  const messages: string[] = [];
  socket.addEventListener("message", once, { once: true });
  socket.addEventListener("message", removed);
  socket.removeEventListener("message", removed);
  socket.onmessage = (e) => {
    messages.push(e.data);
  };
  socket.onopen = () => socket.send("submit once");
  socket.onerror = () => {
    throw Error("observer failure");
  };
  const close = vi.fn();
  socket.addEventListener("close", close);
  fixture.emit({ id: sid, type: "open" });
  fixture.emit({ id: sid, type: "open" });
  expect(socket.readyState).toBe(socket.OPEN);
  expect(fixture.native.sendText).toHaveBeenCalledExactlyOnceWith(sid, "submit once");
  fixture.emit({ id: sid + 1, type: "message", text: "different socket" });
  fixture.emit({ id: sid, type: "message", text: "first" });
  fixture.emit({ id: sid, type: "message", text: "second" });
  expect(messages).toEqual(["first", "second"]);
  expect(once).toHaveBeenCalledOnce();
  expect(removed).not.toHaveBeenCalled();
  fixture.emit({ id: sid, type: "error" });
  fixture.emit({ id: sid, type: "close", code: 1000 });
  expect(socket.readyState).toBe(socket.CLOSED);
  expect(close).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: 1006, wasClean: false, reason: "" }),
  );
});

it("closes a connecting socket once and ignores late open and message callbacks", async () => {
  const { lanSocket } = await import("../../src/platform/lan/bridge.js");
  const socket = lanSocket(wss, {}, pin);
  const id = idAt(fixture.native.startSocket);
  const open = vi.fn();
  const message = vi.fn();
  const close = vi.fn();
  socket.onopen = open;
  socket.onmessage = message;
  socket.onclose = close;
  socket.close();
  socket.close();
  expect(socket.readyState).toBe(socket.CLOSING);
  expect(fixture.native.closeSocket).toHaveBeenCalledExactlyOnceWith(id, 1000);
  fixture.emit({ id, type: "open" });
  fixture.emit({ id, type: "message", text: "late" });
  fixture.emit({ id, type: "close", code: 1006 });
  expect(open).not.toHaveBeenCalled();
  expect(message).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(socket.readyState).toBe(socket.CLOSED);
  expect(fixture.remove).toHaveBeenCalledOnce();
});

it("does not expose or follow a redirect, even with RequestInit.redirect set to follow", async () => {
  const { lanFetch } = await import("../../src/platform/lan/bridge.js");
  const pending = lanFetch(https, { redirect: "follow" }, pin);
  const id = idAt(fixture.native.startRequest);
  fixture.emit({
    id,
    type: "response",
    status: 307,
    headers: [["Location", "https://elsewhere.invalid"]],
    body: "",
  });
  await expect(pending).rejects.toThrow(/^LAN transport failed$/);
  expect(fixture.native.startRequest).toHaveBeenCalledOnce();
});
