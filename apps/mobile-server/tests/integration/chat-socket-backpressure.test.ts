import { isProgress } from "@codexbun/mobile-protocol/chats";
import { expect, it, vi } from "vite-plus/test";
import { localBridge } from "../../src/desktop/loopback.ts";
import { sharedChats } from "../../src/chats/shares.ts";
import { serveChats } from "../../src/phone/socket.ts";

it.each(["drain", "disconnect", "timeout", "close-after-drain"] as const)(
  "holds the next snapshot while a WebSocket is backpressured until %s",
  async (outcome) => {
    const bridge = localBridge("a".repeat(64));
    const pending = { status: "pending", reply: "", pendingQuestions: 2 };
    const completed = { status: "completed", reply: "done" };
    const chunks = [pending, completed].map((p) => JSON.stringify(p) + "\n").join("");
    const controller = new AbortController();
    const socket = {
      data: {
        started: false,
        abort: controller,
        heartbeat: outcome === "close-after-drain",
        grant: {
          run: (
            op: string,
            _: unknown,
            signal: AbortSignal,
            emit: Parameters<typeof bridge.stream>[3],
          ) => bridge.stream("route", op, signal, emit),
        },
      },
      send: vi.fn(() => -1),
      close: vi.fn(),
      getBufferedAmount: () => 0,
    };
    const serve = vi.fn<
      (config: {
        websocket: {
          message(ws: typeof socket, raw: string): Promise<void>;
          drain(ws: typeof socket): void;
          close(ws: typeof socket): void;
        };
      }) => void
    >();
    vi.useFakeTimers();
    vi.stubGlobal("Bun", { serve });
    vi.stubGlobal("fetch", async () => new Response(chunks));
    try {
      serveChats(
        0,
        "https://example.test",
        sharedChats(() => undefined, bridge),
        async () => new Response(),
      );
      const { websocket } = serve.mock.calls[0]![0];
      const done = websocket.message(
        socket,
        JSON.stringify({ type: "watch", op: "operation-0000001" }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.send.mock.calls).toEqual([
        [JSON.stringify(socket.data.heartbeat ? { ...pending, heartbeat: true } : pending)],
      ]);
      if (outcome === "disconnect") websocket.close(socket);
      else if (outcome === "timeout") await vi.advanceTimersByTimeAsync(30000);
      else if (outcome === "close-after-drain") {
        websocket.drain(socket);
        websocket.close(socket);
      } else {
        websocket.drain(socket);
        await vi.advanceTimersByTimeAsync(0);
        expect(socket.send.mock.calls).toEqual([
          [JSON.stringify(pending)],
          [JSON.stringify(completed)],
        ]);
        expect(socket.close).not.toHaveBeenCalled();
        websocket.drain(socket);
      }
      await done;
      if (outcome === "disconnect" || outcome === "close-after-drain")
        expect(socket.close).not.toHaveBeenCalled();
      else
        expect(socket.close).toHaveBeenCalledExactlyOnceWith(outcome === "timeout" ? 1011 : 1000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.abort();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

it("allows the full desktop discovery budget for thread and global resource requests", async () => {
  const timeout = vi.fn();
  const serve =
    vi.fn<(config: { fetch(req: Request, srv: { timeout: typeof timeout }): unknown }) => void>();
  vi.stubGlobal("Bun", { serve });
  try {
    serveChats(
      0,
      "https://example.test",
      sharedChats(() => undefined, localBridge(undefined)),
      async () => new Response(),
    );
    const handler = serve.mock.calls[0]![0];
    for (const prefix of ["", `/threads/${crypto.randomUUID()}`]) {
      const request = new Request(`https://example.test/v1${prefix}/resources/skills`);
      await handler.fetch(request, { timeout });
      expect(timeout).toHaveBeenLastCalledWith(request, 38);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("allows only absent or bounded pending question counts and never on terminal snapshots", () => {
  const pending = { status: "pending", reply: "" };
  expect(isProgress(pending)).toBe(true);
  for (const pendingQuestions of [0, 1, 2, 3, 4])
    expect(isProgress({ ...pending, pendingQuestions })).toBe(true);
  for (const pendingQuestions of [
    -1,
    5,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "2",
    null,
  ])
    expect(isProgress({ ...pending, pendingQuestions })).toBe(false);
  for (const status of ["completed", "interrupted", "unknown", "failed"]) {
    expect(isProgress({ status, reply: "" })).toBe(true);
    expect(isProgress({ status, reply: "", pendingQuestions: 0 })).toBe(false);
  }
});
