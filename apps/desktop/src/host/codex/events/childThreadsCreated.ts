import type { ChildThreadsCreatedEvent } from "@shared/conversation/conversation.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { asRecord } from "../turns/planMode.ts";

// rust-v0.172.0 ThreadItem::CollabAgentToolCall: only spawn receivers denote children.
// Accept the hyphenated UUID representation emitted by ThreadId, not arbitrary labels.
function readV1ChildThreadsCreated(
  item: Record<string, unknown>,
  threadId: string,
  turnId: string,
): ChildThreadsCreatedEvent | undefined {
  if (
    item.type !== "collabAgentToolCall" ||
    item.tool !== "spawnAgent" ||
    item.status !== "completed" ||
    item.senderThreadId !== threadId ||
    typeof item.id !== "string" ||
    !item.id.trim() ||
    !Array.isArray(item.receiverThreadIds)
  )
    return;
  const children = new Set<string>();
  for (const receiver of item.receiverThreadIds) {
    if (!isCodexThreadId(receiver)) continue;
    const id = receiver.toLowerCase();
    if (id !== threadId.toLowerCase()) children.add(id);
  }
  if (children.size)
    return { type: "childThreadsCreated", threadId, turnId, childThreadIds: [...children] };
}

export function readChildCompletion(item: Record<string, unknown>, parent: string, turnId: string) {
  const { id, agentThreadId } = item;
  if (
    item.type === "subAgentActivity" &&
    item.kind === "completed" &&
    typeof id === "string" &&
    id.trim() &&
    id.length <= 256 &&
    isCodexThreadId(agentThreadId) &&
    agentThreadId.toLowerCase() !== parent.toLowerCase()
  )
    return {
      type: "subAgentCompleted" as const,
      threadId: parent,
      turnId,
      itemId: id,
      childThreadId: agentThreadId,
    };
}

// In rust-v0.172.0, spawn emits Started on the owning parent's turn. A later
// Completed activity reports a child result, not creation. The caller binds
// this item to the parent via the notification envelope or exact thread/read.
function readV2SpawnedChild(item: Record<string, unknown>, parentId: string): string | undefined {
  const { id, agentThreadId } = item;
  if (
    item.type !== "subAgentActivity" ||
    item.kind !== "started" ||
    typeof id !== "string" ||
    !id.trim() ||
    !isCodexThreadId(agentThreadId)
  )
    return;
  const child = agentThreadId.toLowerCase();
  if (child !== parentId.toLowerCase()) return child;
}

export function readChildThreadsCreated(
  item: Record<string, unknown>,
  threadId: string,
  turnId: string,
): ChildThreadsCreatedEvent | undefined {
  const child = readV2SpawnedChild(item, threadId);
  return child
    ? { type: "childThreadsCreated", threadId, turnId, childThreadIds: [child] }
    : readV1ChildThreadsCreated(item, threadId, turnId);
}

export type ChildSpawn = { version: "v1" | "v2"; task?: string; name?: string };

export function confirmedChildSpawns(
  turns: unknown,
  parentId: string,
  requested: ReadonlySet<string>,
) {
  const found = new Map<string, ChildSpawn>();
  if (!Array.isArray(turns)) return found;
  const turnIds = new Set<string>();
  for (const rawTurn of turns as unknown[]) {
    const turn = asRecord(rawTurn);
    // As in readHistory, omitted itemsView means full on legacy turns. An
    // invalid snapshot cannot prove a spawn, even from an earlier turn.
    if (
      !turn ||
      typeof turn.id !== "string" ||
      !turn.id.trim() ||
      turnIds.has(turn.id) ||
      !Array.isArray(turn.items) ||
      (turn.itemsView !== undefined && turn.itemsView !== "full")
    )
      return new Map<string, ChildSpawn>();
    const turnId = turn.id;
    turnIds.add(turnId);
    for (const rawItem of turn.items as unknown[]) {
      const item = asRecord(rawItem);
      if (!item) continue;
      if (item.type === "subAgentActivity") {
        const id = readV2SpawnedChild(item, parentId);
        if (id && requested.has(id)) {
          const name =
            typeof item.agentPath === "string"
              ? item.agentPath.split("/").at(-1)?.trim().slice(0, 80)
              : undefined;
          found.set(id, { ...found.get(id), version: "v2", name });
        }
      } else {
        const spawn = readV1ChildThreadsCreated(item, parentId, turnId);
        for (const id of spawn?.childThreadIds ?? []) {
          if (!requested.has(id)) continue;
          const prior = found.get(id);
          const task =
            typeof item.prompt === "string" ? item.prompt.trim().slice(0, 600) : undefined;
          found.set(id, { version: "v1", ...prior, task: prior?.task || task });
        }
      }
    }
  }
  return found;
}
