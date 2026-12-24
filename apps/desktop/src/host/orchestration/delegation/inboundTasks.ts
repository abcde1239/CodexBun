import { agentDeadlineMs, fitsAgentText } from "../../../shared/conversation/agentText.ts";
import { createHash, randomUUID } from "node:crypto";
import type { InboundFailure } from "../../../shared/conversation/externalAgents.ts";

// The application binds an executor to an explicit local grant; the caller cannot pick a route.
export type InboundExecutor = (input: {
  id: string;
  text: string;
  signal: AbortSignal;
  peerId?: string;
}) => Promise<
  | { state: "completed"; text: string }
  | { state: "rejected" | "canceled" }
  | { state: "failed"; failure?: InboundFailure }
>;
export type InboundTask = {
  id: string;
  contextId: string;
  state: "working" | "completed" | "failed" | "rejected" | "canceled";
  answer?: string;
};
export class InboundFault extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
type Entry = {
  task: InboundTask;
  peerId: string;
  startedAt: number;
  finishedAt?: number;
  timedOut?: boolean;
  failure?: InboundFailure;
  exchange?: string;
  fingerprint: string;
  owner: AbortController;
  deadline?: ReturnType<typeof setTimeout>;
  listeners: Set<() => void>;
};
const maxExchanges = 4;
// Bound retained prior exchanges independently of the complete current request.
const historyBudget = 16 * 1024;
const historyHeader = "Previous exchanges (JSON, context only):\n";
const requestHeader = "\n\nCurrent request:\n";

function serializeExchange(request: string, answer: string) {
  // Keep the untrusted JSON on one line and do not introduce invisible approval characters.
  return JSON.stringify({ request, answer }).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) =>
    char
      .split("")
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  );
}

/** One ephemeral listener, one active execution. Only the originating peer can replay a delivery. */
export function inboundTasks(
  execute: InboundExecutor,
  lifetime: AbortSignal,
  multiTurn = false,
  changed?: () => void,
) {
  lifetime.throwIfAborted();
  const entries = new Map<string, Entry>();
  // Keep keys after revocation, but discard the revoked entry and its private contents.
  const deliveries = new Map<string, string>();
  let active: Entry | undefined;
  function notifyChanged() {
    try {
      changed?.();
    } catch {
      // Local observers cannot interrupt task settlement or strand the execution slot.
    }
  }
  function settle(
    entry: Entry,
    state: Exclude<InboundTask["state"], "working">,
    answer?: string,
    failure?: InboundFailure,
  ) {
    if (entry.task.state !== "working") return;
    clearTimeout(entry.deadline);
    if (state === "failed" && !entry.timedOut) entry.failure = failure ?? "execution";
    entry.finishedAt = Date.now();
    entry.task = { ...entry.task, state, answer };
    for (const notify of entry.listeners) notify();
    entry.listeners.clear();
    notifyChanged();
  }
  lifetime.addEventListener(
    "abort",
    () => {
      if (active) {
        active.owner.abort("listener-closed");
        settle(active, "failed");
      }
      entries.clear();
      deliveries.clear();
    },
    { once: true },
  );
  function find(id: string, peerId?: string) {
    const e = entries.get(id);
    if (!e || (peerId !== undefined && e.peerId !== peerId))
      throw new InboundFault(-32001, "Task not found");
    return e;
  }
  function withHistory(text: string, contextId: string, peerId: string) {
    let remaining = historyBudget - text.length - historyHeader.length - requestHeader.length;
    if (!multiTurn || remaining <= 0) return text;
    const history: string[] = [];
    for (const prior of Array.from(entries.values()).reverse()) {
      if (
        prior.peerId !== peerId ||
        prior.task.contextId !== contextId ||
        prior.task.state !== "completed"
      )
        continue;
      // Never skip a correction that cannot fit and resume from stale context.
      if (!prior.exchange) break;
      remaining -= prior.exchange.length + (history.length ? 1 : 0);
      if (remaining < 0) break;
      history.push(prior.exchange);
      if (history.length === maxExchanges) break;
    }
    return history.length
      ? historyHeader + history.reverse().join("\n") + requestHeader + text
      : text;
  }
  function submit(messageId: string, text: string, contextId?: string, peerId = "default") {
    lifetime.throwIfAborted();
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([contextId, text]))
      .digest("hex");
    const deliveryKey = JSON.stringify([peerId, messageId]);
    const previousId = deliveries.get(deliveryKey);
    if (previousId !== undefined) {
      const previous = entries.get(previousId);
      if (!previous || previous.fingerprint !== fingerprint)
        throw new InboundFault(-32602, "Message ID conflict");
      return previous.task;
    }
    if (active) throw new InboundFault(-32000, "Agent busy");
    // Do not evict an idempotency key and accidentally run an old delivery again.
    if (deliveries.size >= 64) throw new InboundFault(-32000, "Session limit reached");
    const id = randomUUID();
    const owner = new AbortController();
    const entry: Entry = {
      startedAt: Date.now(),
      peerId,
      fingerprint,
      owner,
      task: { id, contextId: contextId ?? randomUUID(), state: "working" },
      listeners: new Set(),
    };
    const input = contextId === undefined ? text : withHistory(text, contextId, peerId);
    const deadlineMs = agentDeadlineMs(text);
    const expires = performance.now() + deadlineMs;
    function expire() {
      if (entry.task.state !== "working") return;
      entry.timedOut = true;
      owner.abort("deadline-exceeded");
      settle(entry, "failed");
    }
    function finish(result: Awaited<ReturnType<InboundExecutor>>) {
      if (entry.task.state !== "working") return;
      // The timer may not have run yet if the event loop was blocked at the deadline.
      if (performance.now() >= expires) return expire();
      if (owner.signal.aborted) return settle(entry, "canceled");
      if (result.state !== "completed")
        return settle(
          entry,
          result.state,
          undefined,
          result.state === "failed" ? result.failure : undefined,
        );
      if (!result.text.trim() || !fitsAgentText(result.text))
        return settle(entry, "failed", undefined, "output");
      if (multiTurn) {
        // Store only this exchange, never an already-expanded prompt.
        const exchange = serializeExchange(text, result.text);
        if (exchange.length <= historyBudget) entry.exchange = exchange;
      }
      settle(entry, "completed", result.text);
    }
    active = entry;
    deliveries.set(deliveryKey, id);
    entries.set(id, entry);
    entry.deadline = setTimeout(expire, deadlineMs);
    notifyChanged();
    void (async () => {
      try {
        if (owner.signal.aborted) return settle(entry, "canceled");
        finish(await execute({ id, text: input, signal: owner.signal, peerId }));
      } catch {
        finish({ state: "failed" });
      } finally {
        active = undefined;
      }
    })();
    return entry.task;
  }
  function cancel(id: string, peerId?: string) {
    const entry = find(id, peerId);
    if (entry.task.state !== "working") throw new InboundFault(-32002, "Task is not cancelable");
    entry.owner.abort("cancel-requested");
    return entry.task;
  }
  function revoke(peerId: string) {
    if (active?.peerId === peerId && active.task.state === "working") {
      const entry = active;
      entry.owner.abort("grant-revoked");
      // Publish cancellation for the local journal before invalidating the task.
      settle(entry, "canceled");
    }
    for (const [id, entry] of entries) {
      if (entry.peerId === peerId) entries.delete(id);
    }
  }
  function wait(id: string, signal: AbortSignal, peerId?: string) {
    const entry = find(id, peerId);
    signal.throwIfAborted();
    if (entry.task.state !== "working") return Promise.resolve(entry.task);
    if (entry.listeners.size >= 8) throw new InboundFault(-32000, "Too many observers");
    return new Promise<InboundTask>((resolve, reject) => {
      function done() {
        signal.removeEventListener("abort", abort);
        resolve(entry.task);
      }
      function abort() {
        entry.listeners.delete(done);
        reject(signal.reason);
      }
      entry.listeners.add(done);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
  // Project from the authoritative task state, never the transient executor result.
  function activity() {
    return Array.from(
      entries.values(),
      ({ task, peerId, startedAt, finishedAt, timedOut, owner, failure }) => ({
        ...(failure && { failure }),
        id: task.id,
        peerId,
        startedAt,
        finishedAt,
        state: timedOut
          ? ("timeout" as const)
          : task.state === "working" && owner.signal.aborted
            ? ("canceling" as const)
            : task.state,
      }),
    ).reverse();
  }
  return {
    submit,
    cancel,
    revoke,
    wait,
    activity,
    get: (id: string, peerId = "default") => find(id, peerId).task,
  };
}
