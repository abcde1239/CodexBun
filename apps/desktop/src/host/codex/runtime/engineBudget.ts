import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { openAppServer } from "../client/appServer.ts";

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
}

const maxLineageReads = 16;
const managedRootDenial =
  "该会话树使用了共享预算。重新连接后无法核实余额；可查看历史，但不能在此树内继续发送。";
const unverifiedLineage = () => new Error("无法确认会话所属的预算根，未发送消息。");

type BudgetOwnerReceipt = { id: string; sessionId: string; parentThreadId: string | null };
type BudgetOwnerCheck = (threadMetadata: unknown) => void | Promise<void>;

function readBudgetOwnerReceipt(thread: unknown, id: string): BudgetOwnerReceipt {
  const metadata = record(thread);
  if (
    !isCodexThreadId(id) ||
    metadata?.id !== id ||
    !isCodexThreadId(metadata.sessionId) ||
    metadata.attachedToThreadId != null ||
    (metadata.parentThreadId != null && !isCodexThreadId(metadata.parentThreadId))
  )
    throw unverifiedLineage();

  const source = metadata.source;
  const sourceObject = record(source);
  const subAgent = sourceObject?.subAgent;
  const subAgentObject = record(subAgent);
  const rootSource =
    source === "cli" ||
    source === "vscode" ||
    source === "exec" ||
    source === "appServer" ||
    (sourceObject !== undefined &&
      Object.keys(sourceObject).length === 1 &&
      typeof sourceObject.custom === "string");
  if (rootSource) {
    if (metadata.parentThreadId !== null || metadata.sessionId !== id) throw unverifiedLineage();
    return { id, sessionId: id, parentThreadId: null };
  }

  const childSource =
    sourceObject !== undefined &&
    Object.keys(sourceObject).length === 1 &&
    (subAgent === "review" ||
      subAgent === "compact" ||
      subAgent === "memory_consolidation" ||
      (subAgentObject !== undefined &&
        Object.keys(subAgentObject).length === 1 &&
        (Object.hasOwn(subAgentObject, "thread_spawn") ||
          typeof subAgentObject.other === "string")));
  if (source != null && source !== "unknown" && !childSource) throw unverifiedLineage();
  let parent = metadata.parentThreadId;
  if (subAgentObject && Object.hasOwn(subAgentObject, "thread_spawn")) {
    const sourceParent = record(subAgentObject.thread_spawn)?.parent_thread_id;
    if (!isCodexThreadId(sourceParent) || (parent != null && parent !== sourceParent))
      throw unverifiedLineage();
    parent = sourceParent;
  }
  if (!isCodexThreadId(parent) || parent === id) throw unverifiedLineage();
  return { id, sessionId: metadata.sessionId, parentThreadId: parent };
}

async function checkBudgetOwner(check: BudgetOwnerCheck, receipt: BudgetOwnerReceipt) {
  try {
    await check(receipt);
  } catch (error) {
    // Preserve the store's explicit managed-root denial without forwarding a raw
    // filesystem error, path, or unchecked diagnostic from a callback.
    if (error instanceof Error && error.message === managedRootDenial)
      throw new Error(managedRootDenial);
    throw unverifiedLineage();
  }
}

export async function checkSavedBudgetLineage(
  request: Awaited<ReturnType<typeof openAppServer>>["request"],
  id: string,
  check: BudgetOwnerCheck,
  signal?: AbortSignal,
) {
  if (!isCodexThreadId(id)) throw unverifiedLineage();
  const seen = new Set<string>();
  const claimedRoots = new Set<string>();
  let target: BudgetOwnerReceipt | undefined;
  let next = id;
  for (let i = 0; i < maxLineageReads; i++) {
    signal?.throwIfAborted();
    if (seen.has(next)) throw unverifiedLineage();
    seen.add(next);

    let thread: unknown;
    try {
      thread = (await request("thread/read", { threadId: next, includeTurns: false }))?.thread;
    } catch {
      // Protocol and IO errors may quote persisted content. Do not retain a cause.
      throw unverifiedLineage();
    }
    signal?.throwIfAborted();
    const receipt = readBudgetOwnerReceipt(thread, next);
    target ??= receipt;
    // An unloaded thread/read can synthesize sessionId = id for descendants.
    // A different sessionId is corroborating evidence, not proof of a parent edge.
    if (receipt.sessionId !== next) claimedRoots.add(receipt.sessionId);
    await checkBudgetOwner(check, receipt);
    if (receipt.parentThreadId !== null) {
      next = receipt.parentThreadId;
      continue;
    }
    if ([...claimedRoots].some((claimed) => claimed !== next)) throw unverifiedLineage();
    const rootId = next;
    const parentId = target.parentThreadId;
    return async (loaded: unknown) => {
      const current = readBudgetOwnerReceipt(loaded, id);
      await checkBudgetOwner(check, current);
      if (
        current.parentThreadId !== parentId ||
        (current.sessionId !== id && current.sessionId !== rootId)
      )
        throw unverifiedLineage();
    };
  }
  throw unverifiedLineage();
}
