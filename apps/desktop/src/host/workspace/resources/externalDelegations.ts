import type { PriorExchange } from "../../../shared/conversation/externalAgents.ts";
import { fitsAgentText } from "../../../shared/conversation/agentText.ts";
import { randomUUID } from "node:crypto";
import { externalChild, type ExternalChild } from "../../orchestration/delegation/externalChild.ts";
import {
  connectLocalPeer,
  InvalidReceipt,
  type Continuation,
  type LocalConnection,
  type LocalPeer,
} from "../../tools/a2a/localTransport.ts";
import { checkLocalTask, runLocalTask, type LocalOutcome } from "../../tools/a2a/localTask.ts";
import type { RemoteProgress } from "../../tools/a2a/localStream.ts";

type Owner = { parentThreadId: string; lifetime: AbortSignal; assertCurrent: () => void };
type Entry = {
  peerId: string;
  previousId?: string;
  stop: AbortController;
  taskId?: string;
  contextId?: string;
  view: ExternalChild;
  busy: boolean;
  checking?: Promise<void>;
  unverified?: boolean;
  announced?: ExternalChild["state"];
  earlier?: PriorExchange[];
};
// Copy short excerpts so a retained slice cannot pin the full message.
function excerpt(text: string, limit: number, suffix = "") {
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - suffix.length).replace(/[\uD800-\uDBFF]$/, "");
  return Buffer.from(prefix).toString() + suffix;
}
// Same-task follow-ups replace the live handle. Retain only bounded, display-only
// excerpts in this lease; they never enter the recovery journal or next request.
function priorExchanges(entry: Entry) {
  const { task, result } = entry.view;
  const text = result?.text ?? "";
  if (!task && !text) return entry.earlier;
  const partial = !!result?.truncated || text.length > 2048;
  const answer = excerpt(text, 2048);
  return [...(entry.earlier ?? []).slice(-3), { task, answer, partial }];
}
function continuationFor(entry: Entry): Continuation | undefined {
  if (entry.unverified || entry.busy) return;
  const { taskId, contextId, view } = entry;
  if (view.state === "waiting-input" && taskId) return { taskId, contextId };
  if (view.state === "completed" && contextId)
    return { contextId, ...(taskId && { referenceTaskIds: [taskId] }) };
}

/** @experimental One host-owned parent lease. No ambient registration, storage, or renderer RPC. */
export function createExternalDelegations({ parentThreadId, lifetime, assertCurrent }: Owner) {
  const peers = new Map<string, LocalConnection>();
  const tasks = new Map<string, Entry>();
  type Handle = {
    delegationId: string;
    previousId?: string;
    peerId: string;
    taskId: string;
    contextId?: string;
  };
  let remember: ((value: Handle) => void) | undefined;
  let onOutcome: ((state: ExternalChild["state"]) => void) | undefined;
  function announce(entry: Entry) {
    const { state, delegationId, cancelRequested } = entry.view;
    if (
      !onOutcome ||
      entry.unverified ||
      cancelRequested ||
      state === "running" ||
      state === "unknown" ||
      state === "interrupted" ||
      entry.announced === state ||
      tasks.get(delegationId) !== entry
    )
      return;
    try {
      guard();
      entry.announced = state;
      onOutcome(state);
    } catch {
      /* A stale owner or failed notification cannot change the remote outcome. */
    }
  }
  function guard() {
    lifetime.throwIfAborted();
    assertCurrent();
  }
  guard();
  lifetime.addEventListener(
    "abort",
    () => {
      for (const entry of tasks.values()) entry.stop.abort("detached");
      tasks.clear();
      peers.clear();
    },
    { once: true },
  );
  function peer(id: string) {
    guard();
    const current = peers.get(id);
    if (!current) throw Error("Unavailable external agent");
    return current;
  }
  function task(id: string) {
    guard();
    const current = tasks.get(id);
    if (!current) throw Error("Unavailable delegation");
    return current;
  }
  function claimed(peerId: string, taskId: string) {
    for (const entry of tasks.values())
      if (entry.peerId === peerId && entry.taskId === taskId) return true;
    return false;
  }
  async function register(target: LocalPeer) {
    guard();
    const connection = await connectLocalPeer(
      target,
      AbortSignal.any([lifetime, AbortSignal.timeout(5000)]),
    );
    guard();
    if (peers.size >= 8) throw Error("Agent limit");
    const peerId = randomUUID();
    peers.set(peerId, connection);
    const { name, protocol, streaming, endpoint } = connection.card;
    return { peerId, name, protocol, streaming, endpoint };
  }
  function prepare(peerId: string, text: string, previousId?: string, description = text) {
    const previous = previousId ? task(previousId) : undefined;
    const previousView = previous?.view;
    const continuation = previous && continuationFor(previous);
    if (previous && (previous.peerId !== peerId || !continuation))
      throw Error("Unavailable continuation");
    const connection = peer(peerId);
    if (!text.trim() || !fitsAgentText(text)) throw Error("Invalid delegation");
    const preview = Object.freeze({
      name: connection.card.name,
      endpoint: connection.card.endpoint,
      text,
    });
    let consumed = false;
    const expires = performance.now() + 60000;
    function confirm(beforeDispatch?: () => void) {
      if (consumed) throw Error("Expired delegation");
      consumed = true;
      if (performance.now() >= expires || peer(peerId) !== connection)
        throw Error("Expired delegation");
      if (
        previous &&
        (task(previousId!) !== previous || previous.busy || previous.view !== previousView)
      )
        throw Error("Expired continuation");
      if (!continuation?.taskId && tasks.size >= 24) throw Error("Delegation limit");
      const delegationId = continuation?.taskId && previousId ? previousId : `a2a:${randomUUID()}`;
      const identity = {
        parentThreadId,
        delegationId,
        name: preview.name,
        task: excerpt(description, 240, "…"),
      };
      const stop = new AbortController();
      const entry: Entry = {
        peerId,
        earlier: previous && continuation?.taskId ? priorExchanges(previous) : undefined,
        previousId: delegationId === previousId ? previous?.previousId : previousId,
        stop,
        busy: true,
        taskId: continuation?.taskId,
        contextId: continuation?.contextId,
        view: externalChild(identity, { state: "submitted", text: "", turnEnded: false }),
      };
      beforeDispatch?.();
      tasks.set(delegationId, entry);
      function update(progress: RemoteProgress | LocalOutcome) {
        if (lifetime.aborted) return;
        if (tasks.get(delegationId) !== entry) return;
        if (
          entry.unverified ||
          (entry.contextId && progress.contextId && entry.contextId !== progress.contextId) ||
          (progress.taskId && progress.taskId !== entry.taskId && claimed(peerId, progress.taskId))
        )
          throw new InvalidReceipt();
        const changed =
          progress.taskId !== entry.taskId ||
          (!!progress.contextId && progress.contextId !== entry.contextId);
        entry.taskId = progress.taskId ?? entry.taskId;
        entry.contextId = progress.contextId ?? entry.contextId ?? continuation?.contextId;
        if (changed && entry.taskId)
          remember?.({
            delegationId,
            previousId: entry.previousId,
            peerId,
            taskId: entry.taskId,
            contextId: entry.contextId,
          });
        const prior = entry.view.preview;
        entry.view = externalChild(identity, progress);
        if (!entry.view.preview && prior && progress.state === "unknown")
          entry.view.preview = prior;
      }
      const done = runLocalTask(connection, text, stop.signal, update, continuation)
        .then(update)
        .catch((error: unknown) =>
          error instanceof InvalidReceipt
            ? quarantine(entry)
            : update({
                state: "unknown",
                taskId: entry.taskId,
                text: "",
                turnEnded: false,
                confirmation: "unconfirmed",
              }),
        )
        .finally(() => {
          entry.busy = false;
          announce(entry);
        });
      return { delegationId, done };
    }
    return { preview, confirm };
  }
  function quarantine(entry: Entry) {
    // Replace the view as well: any proposal referencing the old evidence is stale.
    entry.unverified = true;
    const { delegationId, name, task: description, cancelRequested } = entry.view;
    entry.view = externalChild(
      { delegationId, parentThreadId, name, task: description },
      {
        state: "unknown",
        text: "",
        turnEnded: false,
        confirmation: "unconfirmed",
        cancelRequested,
      },
    );
  }
  async function control(
    id: string,
    action: "get" | "cancel",
    recheckDispatch?: () => void,
    onVerifiedGet?: (view: ExternalChild, peerId: string, taskId: string) => void,
  ): Promise<"local-stop" | "cancel-requested" | "not-sent"> {
    const entry = task(id);
    const connection = peer(entry.peerId);
    if (entry.unverified && action === "cancel") throw Error("Unverified delegation");
    if (entry.checking) {
      await entry.checking;
      if (action === "cancel" && !entry.view.cancelRequested) {
        if (task(id) !== entry) throw Error("Delegation changed");
        return control(id, action, recheckDispatch);
      }
      return "not-sent";
    }
    if (entry.busy) {
      if (action !== "cancel" || entry.stop.signal.aborted) return "not-sent";
      recheckDispatch?.();
      entry.stop.abort();
      // The stream owner may subsequently request remote cancellation if it has a task ID.
      return "local-stop";
    }
    const taskId = entry.taskId;
    if (!taskId || ["completed", "failed", "interrupted"].includes(entry.view.state))
      return "not-sent";
    const pendingCancel = entry.view.cancelRequested && entry.view.state === "unknown";
    if (!pendingCancel || action === "get") recheckDispatch?.();
    entry.busy = true;
    entry.checking = (async () => {
      // Reconcile an unanswered cancellation before sending another mutation.
      let result: LocalOutcome;
      try {
        result = await checkLocalTask(connection, taskId, pendingCancel ? "get" : action);
      } catch (error) {
        if (!(error instanceof InvalidReceipt)) throw error;
        quarantine(entry);
        return;
      }
      guard();
      if (tasks.get(id) !== entry) return;
      const { name, task: description } = entry.view;
      if (entry.contextId && result.contextId && entry.contextId !== result.contextId) {
        quarantine(entry);
        return;
      }
      if (entry.unverified) {
        if (
          result.confirmation !== "query" ||
          result.state === "unknown" ||
          result.taskId !== taskId ||
          (entry.contextId && entry.contextId !== result.contextId)
        )
          return;
        entry.unverified = false;
      }
      if (!entry.contextId && result.contextId) {
        entry.contextId = result.contextId;
        remember?.({
          delegationId: id,
          previousId: entry.previousId,
          peerId: entry.peerId,
          taskId,
          contextId: entry.contextId,
        });
      }
      const identity = { delegationId: id, parentThreadId, name, task: description };
      // Persistence may use only the fresh checked receipt, never the live view's
      // fallback text from a previous observation.
      const verified =
        onVerifiedGet &&
        action === "get" &&
        result.confirmation === "query" &&
        result.taskId === taskId &&
        result.turnEnded
          ? externalChild(identity, result)
          : undefined;
      if (pendingCancel && result.state === "unknown") result.cancelRequested = true;
      if (
        action === "get" &&
        entry.view.state === "waiting-input" &&
        result.state === "input-required" &&
        result.confirmation === "query" &&
        entry.contextId === result.contextId &&
        !result.text.trim() &&
        entry.view.result
      ) {
        result = { ...result, text: entry.view.result.text, partial: entry.view.result.truncated };
      }
      const prior = entry.view.preview;
      entry.view = externalChild(identity, result);
      if (!entry.view.preview && prior && result.state === "unknown") entry.view.preview = prior;
      if (verified) onVerifiedGet?.(verified, entry.peerId, taskId);
    })().finally(() => {
      entry.busy = false;
      entry.checking = undefined;
      if (action === "get") announce(entry);
    });
    await entry.checking;
    return action === "cancel" && !pendingCancel ? "cancel-requested" : "not-sent";
  }
  return {
    register,
    refreshCapabilities(peerId: string, streaming: boolean, acceptedOutputModes?: string[]) {
      const existing = peers.get(peerId);
      if (
        !existing ||
        (existing.card.streaming === streaming &&
          JSON.stringify(existing.card.acceptedOutputModes) === JSON.stringify(acceptedOutputModes))
      )
        return;
      // In-flight calls keep their original transport. New previews bind to the
      // updated capability; old confirmation closures fail the identity check.
      peers.set(peerId, {
        ...existing,
        card: { ...existing.card, streaming, acceptedOutputModes },
      });
    },
    assertCurrent: guard,
    active() {
      return Array.from(tasks.values()).some((e) => e.busy || e.view.state === "running");
    },
    observe(callback: (value: Handle) => void, notify?: typeof onOutcome) {
      onOutcome = notify;
      remember = callback;
    },
    restore({ delegationId, previousId, peerId, taskId, contextId }: Handle) {
      const connection = peer(peerId);
      if (tasks.has(delegationId) || tasks.size >= 24 || claimed(peerId, taskId))
        throw Error("Invalid recovery");
      tasks.set(delegationId, {
        previousId,
        peerId,
        taskId,
        contextId,
        stop: new AbortController(),
        busy: false,
        unverified: true,
        view: externalChild(
          { delegationId, parentThreadId, name: connection.card.name },
          { state: "unknown", text: "", turnEnded: false, confirmation: "unconfirmed" },
        ),
      });
    },
    detach(peerId: string) {
      for (const [id, entry] of tasks)
        if (entry.peerId === peerId) {
          tasks.delete(id);
          entry.stop.abort("detached");
        }
      peers.delete(peerId);
    },
    agents() {
      guard();
      return Array.from(peers, ([peerId, { card }]) => ({
        peerId,
        name: card.name,
        protocol: card.protocol,
        streaming: card.streaming,
      }));
    },
    prepare,
    control,
    taskId(id: string) {
      return task(id).taskId;
    },
    list(detailId?: string) {
      guard();
      return Array.from(tasks.values(), (entry) => ({
        ...entry.view,
        ...(entry.earlier &&
          detailId === entry.view.delegationId && {
            earlier: entry.earlier.map((turn) => ({ ...turn })),
          }),
        ...(entry.unverified && { unverified: true }),
        ...(entry.previousId !== undefined && { previousId: entry.previousId }),
        ...(entry.view.result && { result: { ...entry.view.result } }),
        canContinue: !!continuationFor(entry),
        canCheck: !!entry.taskId && !entry.busy,
        peerId: entry.peerId,
      }));
    },
    forget(id: string) {
      const entry = task(id);
      if (entry.busy || entry.view.state === "running") throw Error("Active delegation");
      tasks.delete(id);
    },
    unregister(id: string) {
      peer(id);
      if (Array.from(tasks.values()).some((entry) => entry.peerId === id))
        throw Error("Delegations still attached");
      peers.delete(id);
    },
  };
}
