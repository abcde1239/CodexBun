import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { ConversationEvent } from "@shared/conversation/conversation.ts";

/** A subset of v2 ThreadItem, not an item payload. Only direct wire statuses survive. */
export type ExecutionItem = Readonly<{
  type:
    | "agentMessage"
    | "plan"
    | "commandExecution"
    | "fileChange"
    | "mcpToolCall"
    | "dynamicToolCall"
    | "collabAgentToolCall"
    | "subAgentActivity"
    | "webSearch"
    | "imageView"
    | "imageGeneration"
    | "hookPrompt"
    | "contextCompaction";
  id: string;
  status?: "inProgress" | "completed" | "failed" | "declined" | "interrupted";
}>;

/** These identities or display states are not ThreadItems. */
export type ExecutionReference = Readonly<{
  kind: "approval" | "question" | "child" | "tool";
  id: string;
  itemId?: string;
  status: "open" | "closed" | "completed" | "failed" | "unknown";
}>;

export type ExecutionReferences = {
  items?: Map<string, ExecutionItem>;
  host?: Map<string, ExecutionReference>;
};
const MAX_REFERENCES = 128;

function full(refs: ExecutionReferences | undefined) {
  return (refs?.items?.size ?? 0) + (refs?.host?.size ?? 0) >= MAX_REFERENCES;
}

function valid(id: string | undefined): id is string {
  return typeof id === "string" && id.length <= 512 && !!id.trim();
}

// A direct parent item/reference outranks a child completion claim, even if it arrived later.
function releaseChildClaim(refs: ExecutionReferences | undefined, id: string) {
  const items = refs?.items;
  const host = refs?.host;
  if (!host || items?.get(id)?.type !== "subAgentActivity") return;
  for (const [key, ref] of host) {
    if (ref.kind !== "child" || ref.itemId !== id || ref.status !== "closed") continue;
    host.set(key, { kind: "child", id: ref.id, status: "unknown" });
    items.delete(id);
    return;
  }
}

function item(
  refs: ExecutionReferences | undefined,
  type: ExecutionItem["type"],
  id: string | undefined,
  status?: ExecutionItem["status"],
) {
  // Key by the actual item id. Repeated text deltas need neither a new key nor a new row.
  if (!id) return refs;
  if (type !== "subAgentActivity") releaseChildClaim(refs, id);
  const old = refs?.items?.get(id);
  if (old) {
    if (
      old.type !== type ||
      !status ||
      status === old.status ||
      (old.status && old.status !== "inProgress")
    )
      return refs;
  } else if (full(refs) || !valid(id)) return refs;
  ((refs ??= {}).items ??= new Map()).set(id, { type, id, ...(status && { status }) });
  return refs;
}

function remember(
  refs: ExecutionReferences | undefined,
  kind: ExecutionReference["kind"],
  id: string,
  status: ExecutionReference["status"],
  itemId?: string,
) {
  if (!valid(id) || (itemId !== undefined && !valid(itemId))) return refs;
  const key = `${kind}:${id}`;
  const old = refs?.host?.get(key);
  if (old) {
    if (old.itemId !== itemId || (old.status !== "open" && old.status !== "unknown")) return refs;
    if (status === "open" || status === "unknown") return refs;
  }
  const claimedItem = kind === "tool" ? id : itemId;
  if (kind !== "child" && claimedItem !== undefined) releaseChildClaim(refs, claimedItem);
  if (!old && full(refs)) return refs;
  ((refs ??= {}).host ??= new Map()).set(key, {
    kind,
    id,
    status,
    ...(itemId !== undefined && { itemId }),
  });
  return refs;
}

// Only UUID thread identities are case-insensitive. Item IDs remain opaque.
export function executionChildId(value: string) {
  return isCodexThreadId(value) ? value.toLowerCase() : value;
}

function completeChild(refs: ExecutionReferences | undefined, id: string, itemId: string) {
  const key = `child:${id}`;
  const child = refs?.host?.get(key);
  // Claim the item before closing its owner. Duplicate receipts, item collisions
  // and dropped evidence at the cap must never close another child.
  if (
    !refs?.host ||
    child?.status !== "unknown" ||
    refs.items?.has(itemId) ||
    refs.host.has(`tool:${itemId}`) ||
    !valid(itemId) ||
    full(refs)
  )
    return;
  for (const ref of refs.host.values()) if (ref.itemId === itemId) return;
  item(refs, "subAgentActivity", itemId);
  refs.host.set(key, { kind: "child", id, status: "closed", itemId });
}

/** The lane has already verified the owner, thread and turn. */
export function observeExecutionReference(
  refs: ExecutionReferences | undefined,
  event: ConversationEvent,
) {
  switch (event.type) {
    case "delta":
    case "message":
      return item(refs, "agentMessage", event.itemId);
    case "plan":
    case "planDelta":
      return item(refs, "plan", event.itemId);
    case "contextCompaction":
      return item(refs, "contextCompaction", event.itemId);
    case "generatedArtifact":
      return item(refs, "imageGeneration", event.itemId);
    case "commandStarted":
    case "commandCompleted":
      return item(refs, "commandExecution", event.itemId, event.status);
    case "fileChange":
      // patchUpdated is a preview, not a started or applied patch.
      return event.stage === "updated"
        ? refs
        : item(refs, "fileChange", event.itemId, event.status);
    case "mcpToolCall":
    case "collabActivity":
      return item(
        refs,
        event.type === "mcpToolCall" ? "mcpToolCall" : "collabAgentToolCall",
        event.itemId,
        event.status === "unknown" ? undefined : event.status,
      );
    case "toolDetail":
      if (event.delta || event.toolType === "reasoning" || event.toolType === "planProgress")
        return refs;
      // Review collapses two wire types. Tool detail status is display-derived.
      if (event.toolType === "review")
        return remember(
          refs,
          "tool",
          event.itemId,
          event.status === "inProgress" ? "open" : event.status,
        );
      return item(refs, event.toolType === "hook" ? "hookPrompt" : event.toolType, event.itemId);
    case "commandApprovalRequested":
    case "fileApprovalRequested":
      return remember(refs, "approval", event.approvalKey, "open", event.itemId);
    case "commandApprovalClosed":
    case "fileApprovalClosed":
      return remember(refs, "approval", event.approvalKey, "closed", event.itemId);
    case "planQuestionRequested":
    case "planQuestionClosed":
      return remember(
        refs,
        "question",
        event.questionKey,
        event.type === "planQuestionRequested" ? "open" : "closed",
        event.itemId,
      );
    case "childThreadsCreated":
      for (let i = 0; i < event.childThreadIds.length && !full(refs); i++) {
        refs = remember(refs, "child", executionChildId(event.childThreadIds[i]), "unknown");
      }
      return refs;
    case "subAgentCompleted":
      completeChild(refs, executionChildId(event.childThreadId), event.itemId);
      return refs;
    default:
      return refs;
  }
}

export function mergeExecutionReferences(
  previous: readonly ExecutionItem[],
  incoming: readonly ExecutionItem[],
  previousHost?: readonly ExecutionReference[],
  incomingHost?: readonly ExecutionReference[],
) {
  let refs: ExecutionReferences | undefined;
  function add(items: readonly ExecutionItem[], host?: readonly ExecutionReference[]) {
    // Reapply the same one-to-one claim when combining independently loaded pages.
    let owners: Map<string, string | null> | undefined;
    if (host)
      for (const ref of host) {
        if (ref.kind !== "child") {
          refs = remember(refs, ref.kind, ref.id, ref.status, ref.itemId);
          continue;
        }
        refs = remember(refs, "child", ref.id, "unknown");
        if (ref.status === "closed" && ref.itemId) {
          const owner = (owners ??= new Map()).get(ref.itemId);
          owners.set(ref.itemId, owner === undefined || owner === ref.id ? ref.id : null);
        }
      }
    for (const entry of items) {
      if (entry.type !== "subAgentActivity") {
        refs = item(refs, entry.type, entry.id, entry.status);
        continue;
      }
      const owner = owners?.get(entry.id);
      if (owner) completeChild(refs, owner, entry.id);
    }
  }
  add(previous, previousHost);
  add(incoming, incomingHost);
  return refs;
}
