import type { Progress } from "@codexbun/mobile-protocol/chats";

export function createProgressStreams() {
  const encoder = new TextEncoder();
  const listeners = new Map<string, Set<() => void>>();
  const streamLifetime = new AbortController();
  function subscribe(
    op: string,
    signal: AbortSignal,
    isPending: () => boolean,
    assertReadable: () => void,
    snapshot: () => Progress,
  ) {
    streamLifetime.signal.throwIfAborted();
    const sinks = listeners.get(op) ?? new Set<() => void>();
    if (sinks.size >= 4) throw Error();
    let stop: (() => void) | undefined;
    let resume: (() => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let closed = false;
        let dirty = true;
        const finish = (close = true) => {
          if (closed) return;
          closed = true;
          clearTimeout(timer);
          sinks.delete(schedule);
          if (!sinks.size) listeners.delete(op);
          signal.removeEventListener("abort", abort);
          streamLifetime.signal.removeEventListener("abort", abort);
          if (close) controller.close();
        };
        const abort = () => finish();
        const flush = () => {
          timer = undefined;
          if (closed || !dirty) return;
          // Progress is cumulative. Reserve one extra slot for the terminal frame
          // so a stalled reader cannot retain the subscription after completion.
          if (controller.desiredSize! <= 0 && isPending()) return;
          try {
            assertReadable();
            // Enqueue may synchronously pull again when a reader is already waiting.
            dirty = false;
            controller.enqueue(encoder.encode(JSON.stringify(snapshot()) + "\n"));
            if (!isPending()) finish();
          } catch {
            finish();
          }
        };
        const schedule = () => {
          dirty = true;
          if (controller.desiredSize! > 0 || !isPending()) timer ??= setTimeout(flush, 40);
        };
        resume = () => {
          if (!timer) flush();
        };
        sinks.add(schedule);
        listeners.set(op, sinks);
        stop = () => finish(false);
        signal.addEventListener("abort", abort, { once: true });
        streamLifetime.signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) finish();
        else flush();
      },
      pull() {
        resume?.();
      },
      cancel() {
        stop?.();
      },
    });
    return new Response(body, {
      headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
    });
  }
  return {
    subscribe,
    notify(op: string) {
      for (const schedule of listeners.get(op) ?? []) schedule();
    },
    close() {
      streamLifetime.abort();
    },
  };
}
