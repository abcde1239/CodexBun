import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve, sep, win32 } from "node:path";
import type {
  DecideFileApproval,
  FileApprovalEvent,
  FileApprovalRef,
  FileChange,
  FileChangeEvent,
} from "@shared/conversation/conversation.ts";
import type { FileApprovalReply, Packet } from "../client/appServer.ts";

type Entry = { ref: FileApprovalRef; reply: FileApprovalReply };

// A display-scope check, not a substitute for the engine's filesystem sandbox.
function inWorkspace(cwd: string, path: string) {
  if (!path.trim() || /[\p{Cc}\p{Cf}]/u.test(path) || path.split(/[\\/]/).includes(".."))
    return false;
  if (win32.isAbsolute(path) && !isAbsolute(path)) return false;
  if (
    /^(?:[\\/]{2}|[a-z]:(?![\\/]))/i.test(path) ||
    path.replace(/^[a-z]:[\\/]/i, "").includes(":")
  )
    return false;
  const local = relative(cwd, resolve(cwd, path));
  return Boolean(local && local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local));
}

// A registry lives for one turn on one connection. Wire IDs never cross the desktop RPC.
export function createFileApprovals(cwd: string, emit: (event: FileApprovalEvent) => void) {
  let retired = false;
  const snapshots = new Map<string, FileChange[]>();
  const finished = new Set<string>();
  const pending = new Map<string | number, Entry>();

  function remove(id: string | number, decision?: "accept" | "decline") {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    try {
      if (decision) entry.reply(decision);
    } finally {
      emit({ type: "fileApprovalClosed", ...entry.ref });
    }
  }

  function snapshot(itemId: string, event: FileChangeEvent | undefined, terminal: boolean) {
    if (retired) return;
    for (const [id, entry] of pending) if (entry.ref.itemId === itemId) remove(id, "decline");
    snapshots.delete(itemId);
    if (terminal || (event && event.status !== "inProgress")) finished.add(itemId);
    const changes = event?.changes;
    if (
      !finished.has(itemId) &&
      changes?.length &&
      changes.every(
        (change) =>
          change.diff.trim() &&
          inWorkspace(cwd, change.path) &&
          (change.operation !== "update" ||
            change.movePath === null ||
            inWorkspace(cwd, change.movePath)),
      )
    )
      snapshots.set(itemId, changes);
  }

  function request(packet: Packet, reply: FileApprovalReply, threadId: string, turnId: string) {
    const { id, params } = packet;
    if (id === undefined || retired) return reply("decline");
    if (pending.has(id)) {
      remove(id, "decline");
      return;
    }
    const itemId = params?.itemId;
    const changes = itemId ? snapshots.get(itemId) : undefined;
    if (
      !itemId ||
      !changes ||
      params?.threadId !== threadId ||
      params.turnId !== turnId ||
      params.grantRoot != null ||
      (params.reason != null && typeof params.reason !== "string")
    )
      return reply("decline");
    for (const [oldId, entry] of pending) {
      if (entry.ref.itemId !== itemId) continue;
      // Two live requests for the same operation leave the intended authority ambiguous.
      remove(oldId, "decline");
      return reply("decline");
    }
    const ref = { threadId, turnId, itemId, approvalKey: randomUUID() };
    pending.set(id, { ref, reply });
    emit({ type: "fileApprovalRequested", ...ref, changes, reason: params.reason ?? null });
  }

  return {
    request,
    snapshot,
    resolved(id: string | number) {
      remove(id);
    },
    clear() {
      retired = true;
      for (const id of pending.keys()) remove(id, "decline");
      snapshots.clear();
    },
    decide(answer: DecideFileApproval) {
      for (const [id, { ref }] of pending) {
        if (
          answer?.approvalKey === ref.approvalKey &&
          answer.threadId === ref.threadId &&
          answer.turnId === ref.turnId &&
          answer.itemId === ref.itemId &&
          (answer.decision === "accept" || answer.decision === "decline")
        ) {
          // An explicit decision consumes this operation, even if the engine sends another
          // request ID or republishes a snapshot before reporting completion.
          finished.add(ref.itemId);
          snapshots.delete(ref.itemId);
          remove(id, answer.decision);
          return;
        }
      }
      throw new Error("This file approval is no longer active or does not match");
    },
  };
}
