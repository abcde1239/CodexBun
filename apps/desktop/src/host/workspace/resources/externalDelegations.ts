import { randomUUID } from "node:crypto";
import { externalChild, type ExternalChild } from "../../orchestration/delegation/externalChild.ts";
import {
  connectLocalPeer,
  type LocalConnection,
  type LocalPeer,
} from "../../tools/a2a/localTransport.ts";
import { checkLocalTask, runLocalTask, type LocalOutcome } from "../../tools/a2a/localTask.ts";
import type { RemoteProgress } from "../../tools/a2a/localStream.ts";

type Owner = { parentThreadId: string; lifetime: AbortSignal; assertCurrent: () => void };
type Entry = {
  peerId: string;
  stop: AbortController;
  taskId?: string;
  contextId?: string;
  view: ExternalChild;
  busy: boolean;
  checking?: Promise<void>;
};
/** @experimental One host-owned parent lease. No ambient registration, storage, or renderer RPC. */
export function createExternalDelegations({ parentThreadId, lifetime, assertCurrent }: Owner) {
  const peers = new Map<string, LocalConnection>();
  const tasks = new Map<string, Entry>();
  type Handle = { delegationId: string; peerId: string; taskId: string; contextId?: string };
  let remember: ((value: Handle) => void) | undefined;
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
  function prepare(peerId: string, text: string, previousId?: string) {
    const previous = previousId ? task(previousId) : undefined;
    const previousView = previous?.view;
    if (
      previous &&
      (previous.busy ||
        previous.peerId !== peerId ||
        !previous.contextId ||
        !["waiting-input", "completed"].includes(previous.view.state))
    )
      throw Error("Unavailable continuation");
    const continuation = previous
      ? {
          contextId: previous.contextId,
          ...(previous.view.state === "completed" ? {} : { taskId: previous.taskId }),
        }
      : undefined;
    const connection = peer(peerId);
    if (!text.trim() || text.length > 16384) throw Error("Invalid delegation");
    const preview = Object.freeze({
      name: connection.card.name,
      endpoint: connection.card.endpoint,
      text,
    });
    let consumed = false;
    const expires = performance.now() + 60000;
    function confirm() {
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
        task: text.slice(0, 240),
      };
      const stop = new AbortController();
      const entry: Entry = {
        peerId,
        stop,
        busy: true,
        taskId: continuation?.taskId,
        contextId: continuation?.contextId,
        view: externalChild(identity, { state: "submitted", text: "", turnEnded: false }),
      };
      tasks.set(delegationId, entry);
      function update(progress: RemoteProgress | LocalOutcome) {
        if (lifetime.aborted) return;
        if (tasks.get(delegationId) !== entry) return;
        if (entry.contextId && progress.contextId && entry.contextId !== progress.contextId) {
          entry.view = { ...entry.view, state: "unknown", confirmation: "unconfirmed" };
          return;
        }
        const changed =
          progress.taskId !== entry.taskId ||
          (!!progress.contextId && progress.contextId !== entry.contextId);
        entry.taskId = progress.taskId ?? entry.taskId;
        entry.contextId = progress.contextId ?? entry.contextId ?? continuation?.contextId;
        if (changed && entry.taskId)
          remember?.({ delegationId, peerId, taskId: entry.taskId, contextId: entry.contextId });
        const prior = entry.view.preview;
        entry.view = externalChild(identity, progress);
        if (!entry.view.preview && prior && progress.state === "unknown")
          entry.view.preview = prior;
      }
      const done = runLocalTask(connection, text, stop.signal, update, continuation)
        .then(update, () =>
          update({
            state: "unknown",
            taskId: entry.taskId,
            text: "",
            turnEnded: false,
            confirmation: "unconfirmed",
          }),
        )
        .finally(() => {
          entry.busy = false;
        });
      return { delegationId, done };
    }
    return { preview, confirm };
  }
  async function control(id: string, action: "get" | "cancel") {
    const entry = task(id);
    const connection = peer(entry.peerId);
    if (entry.checking) {
      await entry.checking;
      if (action === "cancel" && !entry.view.cancelRequested) await control(id, action);
      return;
    }
    if (entry.busy) {
      if (action === "cancel") entry.stop.abort();
      return;
    }
    const taskId = entry.taskId;
    if (!taskId || ["completed", "failed", "interrupted"].includes(entry.view.state)) return;
    entry.busy = true;
    entry.checking = (async () => {
      const result = await checkLocalTask(connection, taskId, action);
      guard();
      const { name, task: description } = entry.view;
      if (entry.contextId && result.contextId && entry.contextId !== result.contextId)
        throw Error("Unexpected context");
      entry.contextId ??= result.contextId;
      const prior = entry.view.preview;
      entry.view = externalChild(
        { delegationId: id, parentThreadId, name, task: description },
        result,
      );
      if (!entry.view.preview && prior && result.state === "unknown") entry.view.preview = prior;
    })().finally(() => {
      entry.busy = false;
      entry.checking = undefined;
    });
    await entry.checking;
  }
  return {
    register,
    assertCurrent: guard,
    active() {
      return Array.from(tasks.values()).some((e) => e.busy || e.view.state === "running");
    },
    observe(callback: (value: Handle) => void) {
      remember = callback;
    },
    restore({ delegationId, peerId, taskId, contextId }: Handle) {
      const connection = peer(peerId);
      if (tasks.has(delegationId) || tasks.size >= 24) throw Error("Invalid recovery");
      tasks.set(delegationId, {
        peerId,
        taskId,
        contextId,
        stop: new AbortController(),
        busy: false,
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
    list() {
      guard();
      return Array.from(tasks.values(), (entry) => ({
        ...structuredClone(entry.view),
        canContinue:
          !!entry.contextId &&
          !entry.busy &&
          ["waiting-input", "completed"].includes(entry.view.state),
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
