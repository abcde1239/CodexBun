import type { FileChange, FileChangeEvent } from "@shared/conversation/conversation.ts";
import type { Packet } from "../client/appServer.ts";
import { markWrittenTextSnapshots } from "./writtenTextSnapshot.ts";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

// These are complete lists, not fragments to append. Never present a partial/malformed
// snapshot as an authoritative list of files.
function readChanges(value: unknown): FileChange[] | undefined {
  if (!Array.isArray(value)) return;
  const changes: FileChange[] = [];
  for (const entry of value) {
    if (!record(entry)) return;
    const { path, diff, kind } = entry;
    if (typeof path !== "string" || typeof diff !== "string" || !record(kind)) return;
    if (kind.type === "add") changes.push({ path, diff, operation: "add" });
    else if (kind.type === "delete") changes.push({ path, diff, operation: "delete" });
    else if (
      kind.type === "update" &&
      (kind.move_path === null || typeof kind.move_path === "string")
    ) {
      changes.push({ path, diff, operation: "update", movePath: kind.move_path });
    } else return;
  }
  return changes;
}

export function readFileChangeEvent(
  method: string | undefined,
  params: NonNullable<Packet["params"]>,
  threadId: string,
  turnId: string,
): FileChangeEvent | undefined {
  if (method === "item/fileChange/patchUpdated") {
    if (typeof params.itemId !== "string") return;
    const changes = readChanges(params.changes);
    if (changes)
      return {
        type: "fileChange",
        stage: "updated",
        status: "inProgress",
        threadId,
        turnId,
        itemId: params.itemId,
        changes,
      };
  }
  if (method !== "item/started" && method !== "item/completed") return;
  const item = params.item;
  if (item?.type !== "fileChange" || typeof item.id !== "string") return;
  const { status } = item;
  if (
    status !== "inProgress" &&
    status !== "completed" &&
    status !== "failed" &&
    status !== "declined"
  )
    return;
  const changes = readChanges(item.changes);
  if (changes)
    return {
      type: "fileChange",
      stage: method === "item/started" ? "started" : "completed",
      status,
      threadId,
      turnId,
      itemId: item.id,
      changes:
        method === "item/completed" && status === "completed"
          ? markWrittenTextSnapshots(item as { id: string; changes?: unknown }, changes)
          : changes,
    };
}
