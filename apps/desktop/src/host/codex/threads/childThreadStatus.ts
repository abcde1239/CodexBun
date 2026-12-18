import type { ChildTask } from "@shared/conversation/childThreadStatus.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { openAppServer } from "../client/appServer.ts";
import { confirmedChildSpawns, type ChildSpawn } from "../events/childThreadsCreated.ts";
import { asRecord } from "../turns/planMode.ts";
import { listedSpawnParent, readValidatedThread, spawnParent } from "./projectThreads.ts";
import { readTurnDurationMs } from "../turns/turnTiming.ts";

type ThreadRead = Awaited<ReturnType<typeof openAppServer>>["request"];
type ThreadPair = { workspace: string; parentThreadId: string; childThreadId: string };

async function inspectChild(
  server: { request: ThreadRead },
  workspace: string,
  spawn: ChildSpawn,
  parentThreadId: string,
  childThreadId: string,
  signal: AbortSignal,
  live: boolean,
): Promise<ChildTask | undefined> {
  const { version, task } = spawn;
  // V2 must pass the direct-parent filter; never fall back to ordinary list
  // or the V1 null-list-parent allowance if that dedicated query fails.
  const listedParent = await listedSpawnParent(
    server,
    workspace,
    signal,
    childThreadId,
    version === "v2" ? { directParentThreadId: parentThreadId } : { allowNullListParent: true },
  );
  if (listedParent !== parentThreadId) return;
  const child = await readValidatedThread(server, workspace, signal, childThreadId);
  signal.throwIfAborted();
  if (
    spawnParent(child) !== parentThreadId ||
    (version === "v2" && asRecord(child)?.attachedToThreadId !== null) ||
    !Array.isArray(child.turns)
  )
    return;

  const fields = asRecord(child);
  const text = (value: unknown, limit: number) =>
    typeof value === "string" ? value.trim().slice(0, limit) || undefined : undefined;
  const info: ChildTask = {
    id: childThreadId,
    name:
      text(fields?.agentNickname, 80) ??
      text(fields?.name, 80) ??
      spawn.name ??
      text(fields?.agentRole, 80),
    task,
    preview: task ? undefined : text(fields?.preview, 240),
    state: "unknown",
  };
  const runtime = asRecord(fields?.status);
  const state = runtime?.type;
  const turn = asRecord(child.turns.at(-1));
  // A detached App Server cannot prove another process is still running a turn.
  if (state === "active") {
    if (live && Array.isArray(runtime?.activeFlags)) {
      info.state = "running";
      if (
        turn?.status === "inProgress" &&
        typeof turn.id === "string" &&
        turn.id.trim() &&
        turn.id.length <= 256
      )
        info.activeTurnId = turn.id;
    }
    return info;
  }
  if (state !== "notLoaded" && (!live || state !== "idle")) return info;
  if (typeof turn?.id !== "string" || !turn.id.trim()) return info;
  if (
    (readTurnDurationMs(turn.completedAt) !== undefined ||
      readTurnDurationMs(turn.durationMs) !== undefined) &&
    (turn.status === "completed" || turn.status === "failed" || turn.status === "interrupted")
  )
    info.state = turn.status;
  return info;
}

export async function inspectChildTasks(
  request: ThreadRead,
  workspace: string,
  parentThreadId: string,
  ids: readonly string[],
  signal: AbortSignal,
  live: boolean,
): Promise<ChildTask[]> {
  if (!ids.length || ids.length > 12 || !ids.every((id) => validPair(parentThreadId, id)))
    return [];
  const server = { request: (method: string, params: object) => request(method, params, signal) };
  const parent = await untilAbort(
    () => readValidatedThread(server, workspace, signal, parentThreadId),
    signal,
  );
  const tasks: ChildTask[] = [];
  const spawns = confirmedChildSpawns(parent.turns, parentThreadId, new Set(ids));
  for (const [id, spawn] of spawns) {
    try {
      const task = await untilAbort(
        () => inspectChild(server, workspace, spawn, parentThreadId, id, signal, live),
        signal,
      );
      if (task) tasks.push(task);
    } catch {
      signal.throwIfAborted();
    }
  }
  return tasks;
}

export async function interruptChildTask(
  request: ThreadRead,
  pair: ThreadPair,
  expectedTurnId: string,
  signal: AbortSignal,
  assertCurrent: () => void,
) {
  if (!expectedTurnId?.trim() || expectedTurnId.length > 256) return false;
  const [task] = await inspectChildTasks(
    request,
    pair.workspace,
    pair.parentThreadId,
    [pair.childThreadId],
    signal,
    true,
  );
  if (!task || task.activeTurnId !== expectedTurnId) return false;
  signal.throwIfAborted();
  assertCurrent();
  await request("turn/interrupt", { threadId: pair.childThreadId, turnId: expectedTurnId }, signal);
  return true;
}

export async function inspectSavedChildTasks(
  workspace: string,
  binary: string | undefined,
  parent: string,
  ids: string[],
  signal: AbortSignal,
) {
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    purpose: "thread-history",
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return await inspectChildTasks(server.request, workspace, parent, ids, signal, false);
  } finally {
    void server.close();
  }
}

function validPair(parentThreadId: string, childThreadId: string) {
  return (
    isCodexThreadId(parentThreadId) &&
    isCodexThreadId(childThreadId) &&
    childThreadId === childThreadId.toLowerCase() &&
    parentThreadId.toLowerCase() !== childThreadId
  );
}

// Bound the whole probe, including local workspace checks. Each RPC also uses
// the same signal to release its receipt without closing the shared conversation.
async function untilAbort<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([read(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
