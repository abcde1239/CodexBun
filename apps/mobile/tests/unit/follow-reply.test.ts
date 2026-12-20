import { it, expect, vi } from "vite-plus/test";
import { followReply } from "../../src/features/transcript/followReply.ts";

const lanSocket = vi.hoisted(() => vi.fn());
vi.mock("../../src/platform/lan/lanClient", () => ({
  lanAvailable: () => true,
  lanFetch: vi.fn(),
  lanSocket,
}));

it("handles a native socket constructor failure without losing the screen or replaying a send", () => {
  class Unavailable {
    constructor() {
      throw Error("offline");
    }
  }
  const received = vi.fn();
  const notice = vi.fn();
  const stop = followReply(
    { origin: "https://host.test", token: "device" },
    "t",
    "op",
    "hello",
    received,
    notice,
    Unavailable as unknown as NonNullable<Parameters<typeof followReply>[6]>,
  );
  expect(received).toHaveBeenCalledExactlyOnceWith({ status: "failed", reply: "" });
  expect(notice).toHaveBeenCalledOnce();
  stop();
});

it.each(["completed", "failed", "interrupted", "unknown", "unmount"])(
  "coalesces pending snapshots without a stale paint after %s",
  (end) => {
    vi.useFakeTimers();
    try {
      let frame!: (status: string, reply: string) => void;
      class Socket {
        constructor() {
          frame = (status, reply) => this.onmessage({ data: JSON.stringify({ status, reply }) });
        }
        onmessage = (_event: { data: string }) => {};
        close = vi.fn();
      }
      const receive = vi.fn();
      const stop = followReply(
        { origin: "https://example.test", token: "test" },
        "thread",
        "phone-op-123456789",
        undefined,
        receive,
        vi.fn(),
        Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
      );
      frame("pending", "1");
      frame("pending", "12");
      frame("pending", "123");
      expect(receive.mock.calls.map(([p]) => p.reply)).toEqual(["1"]);
      vi.advanceTimersByTime(50);
      expect(receive.mock.calls.map(([p]) => p.reply)).toEqual(["1", "123"]);
      frame("pending", "1234");
      if (end === "unmount") stop();
      else frame(end, "final");
      const expected = end === "unmount" ? ["1", "123"] : ["1", "123", "final"];
      expect(receive.mock.calls.map(([p]) => p.reply)).toEqual(expected);
      vi.advanceTimersByTime(100);
      expect(receive.mock.calls.map(([p]) => p.reply)).toEqual(expected);
      stop();
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each(["default", "configured"])(
  "sends %s options once and reconnects with only the receipt",
  (mode) => {
    vi.useFakeTimers();
    try {
      const sockets: Socket[] = [];
      class Socket {
        constructor() {
          sockets.push(this);
        }
        send = vi.fn();
        close = vi.fn();
        onopen = () => {};
        onclose = (_e: { code: number }) => {};
        onmessage = (_e: { data: string }) => {};
      }
      const receive = vi.fn(),
        op = "phone-op-123456789";
      const payload =
        mode === "default" ? "hi" : { text: "hi", options: { model: "example", effort: "low" } };
      const stop = followReply(
        { origin: "https://example.test", token: "test" },
        "route",
        op,
        payload,
        receive,
        vi.fn(),
        Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
      );
      const first = sockets[0];
      first.onopen();
      expect(JSON.parse(first.send.mock.calls[0][0])).toEqual({
        type: "send",
        op,
        ...(typeof payload === "string" ? { text: payload } : payload),
      });
      const partial = { reply: "半", status: "pending" };
      first.onmessage({ data: JSON.stringify(partial) });
      expect(receive).toHaveBeenLastCalledWith(partial);
      vi.advanceTimersByTime(30000);
      expect(first.close).not.toHaveBeenCalled();
      first.onclose({ code: 1006 });
      vi.advanceTimersByTime(500);
      const next = sockets[1];
      next.onopen();
      expect(JSON.parse(next.send.mock.calls[0][0])).toEqual({ type: "watch", op });
      vi.advanceTimersByTime(20000);
      expect(next.close).toHaveBeenCalledOnce();
      next.onclose({ code: 1006 });
      vi.advanceTimersByTime(1000);
      const recovered = sockets[2];
      recovered.onopen();
      expect(JSON.parse(recovered.send.mock.calls[0][0])).toEqual({ type: "watch", op });
      const final = { reply: "半句", status: "completed" };
      recovered.onmessage({ data: JSON.stringify(final) });
      recovered.onclose({ code: 1000 });
      vi.advanceTimersByTime(30000);
      expect(sockets).toHaveLength(3);
      expect(receive).toHaveBeenLastCalledWith(final);
      stop();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("rediscovers a lost relay route once and reconnects with the original watch receipt", async () => {
  vi.useFakeTimers();
  try {
    const sockets: Socket[] = [];
    class Socket {
      constructor() {
        sockets.push(this);
      }
      send = vi.fn();
      close = vi.fn();
      onopen = () => {};
      onerror = () => {};
      onclose = (_e: { code: number }) => {};
    }
    const recover = vi.fn(async () => {});
    const op = "phone-receipt-00001";
    const stop = followReply(
      { origin: "https://host.test", token: "device" },
      "route",
      op,
      undefined,
      vi.fn(),
      vi.fn(),
      Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
      recover,
    );
    sockets[0].onclose({ code: 1008 });
    await vi.advanceTimersByTimeAsync(501);
    sockets[1].onopen();
    expect(JSON.parse(sockets[1].send.mock.calls[0][0])).toEqual({ type: "watch", op });
    sockets[1].onerror();
    sockets[1].onclose({ code: 1008 });
    await vi.advanceTimersByTimeAsync(30000);
    expect(sockets).toHaveLength(2);
    expect(recover).toHaveBeenCalledOnce();
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a quiet acknowledged turn alive and reconnects watch-only when negotiated heartbeats stop", () => {
  vi.useFakeTimers();
  try {
    const sockets: Socket[] = [];
    class Socket {
      constructor() {
        sockets.push(this);
      }
      send = vi.fn();
      close = vi.fn(() => this.onclose({ code: 1006 }));
      onopen = () => {};
      onclose = (_e: { code: number }) => {};
      onmessage = (_e: { data: string }) => {};
    }
    const receive = vi.fn();
    const stop = followReply(
      { origin: "https://host.test", token: "device" },
      "route",
      "phone-op-123456789",
      "hello",
      receive,
      vi.fn(),
      Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
    );
    const first = sockets[0];
    first.onopen();
    first.onmessage({ data: JSON.stringify({ status: "pending", reply: "", heartbeat: true }) });
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(25000);
      first.onmessage({ data: '"heartbeat"' });
    }
    expect(first.close).not.toHaveBeenCalled();
    expect(receive).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(75500);
    sockets[1].onopen();
    expect(JSON.parse(sockets[1].send.mock.calls[0][0])).toEqual({
      type: "watch",
      op: "phone-op-123456789",
    });
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["resume", "stop"])(
  "ignores an outstanding HTTP read after %s and never resends",
  async (end) => {
    vi.useFakeTimers();
    try {
      const sockets: Socket[] = [];
      class Socket {
        constructor() {
          sockets.push(this);
        }
        send = vi.fn();
        onopen = () => {};
        onclose = (_event: { code: number }) => {};
        onmessage = (_event: { data: string }) => {};
        close = () => this.onclose({ code: 1006 });
      }
      const receive = vi.fn();
      const pending = Promise.withResolvers<{ status: "pending"; reply: string }>();
      const readReceipt = vi.fn(() => pending.promise);
      const stop = followReply(
        { origin: "https://host.test", token: "device" },
        "t",
        "operation-12345678",
        "first",
        receive,
        vi.fn(),
        Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
        undefined,
        readReceipt,
      );
      sockets[0].onopen();
      expect(sockets[0].send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
        { type: "send", op: "operation-12345678", text: "first" },
      ]);
      sockets[0].close();
      expect(readReceipt).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(501);
      sockets[1].onopen();
      expect(sockets[1].send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
        { type: "watch", op: "operation-12345678" },
      ]);
      if (end === "resume")
        sockets[1].onmessage({ data: JSON.stringify({ status: "pending", reply: "new" }) });
      else stop();
      pending.resolve({ status: "pending", reply: "stale" });
      await vi.advanceTimersByTimeAsync(4000);
      expect(readReceipt).toHaveBeenCalledOnce();
      expect(receive.mock.calls.map(([v]) => v.reply)).toEqual(end === "resume" ? ["new"] : []);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("rechecks unknown receipts without repeating warnings and resumes the live watch", async () => {
  vi.useFakeTimers();
  try {
    const sockets: Socket[] = [];
    class Socket {
      constructor() {
        sockets.push(this);
      }
      send = vi.fn();
      onopen = () => {};
      onclose = (_event: { code: number }) => {};
      onmessage = (_event: { data: string }) => {};
      close = () => this.onclose({ code: 1000 });
    }
    const received = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ status: "unknown", reply: "" })
      .mockResolvedValue({ status: "pending", reply: "ok" });
    const stop = followReply(
      { origin: "https://host.test", token: "device" },
      "t",
      "operation-12345678",
      undefined,
      received,
      vi.fn(),
      Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
      undefined,
      read,
    );
    sockets[0].onmessage({ data: JSON.stringify({ status: "unknown", reply: "" }) });
    await vi.advanceTimersByTimeAsync(6600);
    expect(sockets).toHaveLength(2);
    sockets[1].onopen();
    expect(JSON.parse(sockets[1].send.mock.calls[0][0]).type).toBe("watch");
    sockets[1].onmessage({ data: JSON.stringify({ status: "completed", reply: "final" }) });
    expect(received.mock.calls.filter(([v]) => v.status === "unknown")).toHaveLength(1);
    expect(received).toHaveBeenLastCalledWith({ status: "completed", reply: "final" });
    expect(vi.getTimerCount()).toBe(0);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the LAN pin on the thread socket and reconnects with a receipt-only watch", () => {
  vi.useFakeTimers();
  class Socket {
    send = vi.fn();
    close = vi.fn();
    onopen = () => {};
    onclose = (_event: { code: number }) => {};
  }
  const first = new Socket(),
    second = new Socket();
  lanSocket.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const fallback = vi.fn();
  const owner = { origin: "https://10.16.24.50:6654", token: "fixture", lanPin: "01".repeat(32) };
  const op = "phone-op-123456789";
  const stop = followReply(owner, "route", op, "hello", vi.fn(), vi.fn(), fallback);
  try {
    first.onopen();
    expect(first.send).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ type: "send", op, text: "hello" }),
    );
    first.onclose({ code: 1006 });
    vi.advanceTimersByTime(500);
    second.onopen();
    expect(second.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "watch", op }));
    expect(lanSocket).toHaveBeenCalledTimes(2);
    for (const call of lanSocket.mock.calls) {
      expect(call).toEqual([
        "wss://10.16.24.50:6654/v1/threads/route/live",
        expect.objectContaining({
          Origin: owner.origin,
          Authorization: "Bearer fixture",
          "X-CodexBun-Heartbeat": "1",
        }),
        owner.lanPin,
      ]);
    }
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    stop();
    vi.useRealTimers();
  }
});
it.each(["timeout", "error", "send", "invalid"])(
  "recovers from %s without a native close event or a second submission",
  async (cause) => {
    vi.useFakeTimers();
    try {
      const sockets: Socket[] = [];
      class Socket {
        constructor() {
          sockets.push(this);
        }
        send = vi.fn(() => {
          if (cause === "send" && this === sockets[0]) throw Error("offline");
        });
        close = vi.fn();
        onopen = () => {};
        onerror = () => {};
        onclose = (_e: { code: number }) => {};
        onmessage = (_e: { data: string }) => {};
      }
      const receive = vi.fn(),
        poll = vi.fn().mockResolvedValue({ status: "pending", reply: "a" });
      const op = "phone-op-123456789";
      const stop = followReply(
        { origin: "https://example.test", token: "test" },
        "thread",
        op,
        "hello",
        receive,
        vi.fn(),
        Socket as unknown as NonNullable<Parameters<typeof followReply>[6]>,
        undefined,
        poll,
      );
      const first = sockets[0];
      first.onopen();
      if (cause === "error") first.onerror();
      if (cause === "invalid") first.onmessage({ data: "oops" });
      if (cause === "timeout") await vi.advanceTimersByTimeAsync(20000);
      await vi.advanceTimersByTimeAsync(600);
      expect(poll).toHaveBeenCalledOnce();
      expect(first.close).toHaveBeenCalledOnce();
      const second = sockets[1];
      second.onopen();
      expect(second.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "watch", op }));
      first.onclose({ code: 1006 });
      first.onmessage({ data: JSON.stringify({ status: "failed", reply: "late" }) });
      second.onmessage({ data: JSON.stringify({ status: "completed", reply: "ok" }) });
      await vi.advanceTimersByTimeAsync(60000);
      expect(receive.mock.calls.map(([p]) => p.reply)).toEqual(["a", "ok"]);
      expect(sockets).toHaveLength(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  },
);
