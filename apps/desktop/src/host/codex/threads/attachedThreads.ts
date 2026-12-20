import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { RestoredTurn } from "@shared/conversation/conversation.ts";
import { openAppServer } from "../client/appServer.ts";
import { asRecord } from "../turns/planMode.ts";
import { hasRecordedCompletion } from "../turns/turnTiming.ts";
import type { ArtifactReceipts } from "../turns/generatedArtifact.ts";
import { readHistory } from "./history.ts";
import { matchesWorkspace, threadTitle } from "./projectThreads/discovery.ts";
import { verifiedHistoryPage } from "./projectThreads/historyPages.ts";

type Summary = { id: string; title: string };
const sourceKinds = ["cli", "vscode", "appServer"];
const pageSize = 50;
const maxPages = 10;

function unavailable() {
  return new Error("侧聊不可用，请检查所属会话和当前账号。");
}

async function withAttachmentScope<T>(
  workspacePath: string,
  parentThreadId: string,
  binary: string | undefined,
  timeout: number,
  run: (scope: ReturnType<typeof attachmentScope>) => Promise<T>,
  threadId?: string,
): Promise<T> {
  if (
    !isAbsolute(workspacePath) ||
    !isCodexThreadId(parentThreadId) ||
    (threadId !== undefined && (!isCodexThreadId(threadId) || threadId === parentThreadId))
  )
    throw unavailable();
  const workspace = await realpath(workspacePath);
  const signal = AbortSignal.timeout(timeout);
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    purpose: "thread-history",
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return await run(attachmentScope(server, workspace, parentThreadId, signal));
  } finally {
    void server.close();
  }
}

function attachmentScope(
  server: Awaited<ReturnType<typeof openAppServer>>,
  workspace: string,
  parentThreadId: string,
  signal: AbortSignal,
) {
  const params = {
    cwd: workspace,
    sourceKinds,
    archived: false,
    currentAccountOnly: true,
    modelProviders: [],
  };
  const paths = new Map<string, Promise<string | undefined>>();
  const isIndependent = async (row: Record<string, unknown>) =>
    row.ephemeral === false &&
    (row.archived === undefined || row.archived === false) &&
    row.parentThreadId == null &&
    typeof row.source === "string" &&
    sourceKinds.includes(row.source) &&
    (await matchesWorkspace(row.cwd, workspace, paths));
  const isAttached = (row: Record<string, unknown>) =>
    row.attachedToThreadId === parentThreadId && row.id !== parentThreadId && isIndependent(row);

  async function parentAvailable() {
    const receipt = await server.request(
      "thread/list",
      { ...params, includedThreadIds: [parentThreadId], limit: 1 },
      signal,
    );
    const parent = exactRow(receipt, parentThreadId);
    return parent && parent.attachedToThreadId == null && (await isIndependent(parent));
  }

  async function attachedPage(options: { includedThreadIds: string[] } | { cursor?: string }) {
    try {
      const page = await server.request(
        "thread/list",
        {
          ...params,
          attachedToThreadId: parentThreadId,
          sortKey: "updated_at",
          limit: "includedThreadIds" in options ? 1 : pageSize,
          ...options,
        },
        signal,
      );
      if (!Array.isArray(page?.data)) throw new Error("Invalid attached thread page");
      return { data: page.data as unknown[], nextCursor: page.nextCursor };
    } catch (error) {
      // Older clients may reject the filter or silently ignore it. Never retry unscoped.
      if (
        error instanceof Error &&
        /unknown field|unsupported (?:field|parameter|method)|invalid params|method not found/i.test(
          error.message,
        )
      )
        return;
      throw error;
    }
  }

  async function verify(threadId: string) {
    if (!(await parentAvailable())) return;
    const row = exactRow(await attachedPage({ includedThreadIds: [threadId] }), threadId);
    if (!row || !(await isAttached(row))) return;
    signal.throwIfAborted();
    return { updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : undefined };
  }

  async function list(): Promise<Summary[]> {
    if (!(await parentAvailable())) return [];
    const rows = new Map<string, Summary>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let count = 0; count < maxPages; count++) {
      const receipt = await attachedPage(cursor ? { cursor } : {});
      if (!receipt) return [];
      for (const value of receipt.data) {
        const row = asRecord(value);
        if (row && isCodexThreadId(row.id) && !rows.has(row.id) && (await isAttached(row)))
          rows.set(row.id, { id: row.id, title: threadTitle(row.name, row.preview) });
      }
      const next = receipt.nextCursor;
      if (next == null) break;
      if (typeof next !== "string" || !next || next.length > 4096 || seen.has(next))
        throw new Error("Invalid attached thread cursor");
      cursor = next;
      seen.add(next);
    }
    signal.throwIfAborted();
    return [...rows.values()];
  }

  async function read(
    threadId: string,
    before?: string,
    artifactReceipts?: ArtifactReceipts,
  ): Promise<RestoredTurn[]> {
    const page = await verifiedHistoryPage(
      server,
      workspace,
      threadId,
      false,
      signal,
      { limit: 4, before, fresh: true },
      async () => {
        const thread = (
          await server.request("thread/read", { threadId, includeTurns: false }, signal)
        )?.thread;
        const row = asRecord(thread);
        if (!thread || thread.id !== threadId || !row || !(await isAttached(row)))
          throw unavailable();
        return thread;
      },
      () => verify(threadId),
    );
    if (!page) throw unavailable();
    const turns = readHistory(threadId, page.thread.turns, { workspace, artifactReceipts });
    if (page.before && turns[0]) turns[0].historyBefore = page.before;
    if (asRecord(page.thread.status)?.type === "notLoaded") {
      for (const [i, turn] of turns.entries())
        if (!hasRecordedCompletion(page.thread.turns[i])) turn.status = "unknown";
    }
    return turns;
  }

  async function assertParent() {
    // Empty roots may not be indexed yet. The metadata read proves capability
    // without asking a legacy engine to attempt a fork with unknown flags.
    const row = asRecord(
      (
        await server.request(
          "thread/read",
          { threadId: parentThreadId, includeTurns: false },
          signal,
        )
      )?.thread,
    );
    if (
      !row ||
      row.id !== parentThreadId ||
      !Object.hasOwn(row, "attachedToThreadId") ||
      row.attachedToThreadId !== null ||
      row.parentThreadId !== null ||
      row.historyMode !== "paginated" ||
      !(await isIndependent(row))
    )
      throw unavailable();
    signal.throwIfAborted();
  }

  return { list, read, verify, assertParent };
}

function exactRow(receipt: { data?: unknown; nextCursor?: unknown } | undefined, id: string) {
  if (!Array.isArray(receipt?.data) || receipt.data.length !== 1 || receipt.nextCursor != null)
    return;
  const row = asRecord(receipt.data[0]);
  if (row?.id === id) return row;
}

export function listAttachedThreads(
  workspacePath: string,
  parentThreadId: string,
  binary?: string,
): Promise<Summary[]> {
  return withAttachmentScope(workspacePath, parentThreadId, binary, 10_000, (scope) =>
    scope.list(),
  );
}

export function readAttachedThread(
  workspacePath: string,
  parentThreadId: string,
  threadId: string,
  binary?: string,
  before?: string,
  artifactReceipts?: ArtifactReceipts,
): Promise<RestoredTurn[]> {
  return withAttachmentScope(
    workspacePath,
    parentThreadId,
    binary,
    45_000,
    (scope) => scope.read(threadId, before, artifactReceipts),
    threadId,
  );
}

export function assertAttachedThread(
  workspacePath: string,
  parentThreadId: string,
  threadId: string,
  binary?: string,
): Promise<void> {
  return withAttachmentScope(
    workspacePath,
    parentThreadId,
    binary,
    10_000,
    async (scope) => {
      if (!(await scope.verify(threadId))) throw unavailable();
    },
    threadId,
  );
}

export function assertAttachableParent(
  workspacePath: string,
  parentThreadId: string,
  binary?: string,
): Promise<void> {
  return withAttachmentScope(workspacePath, parentThreadId, binary, 10_000, (scope) =>
    scope.assertParent(),
  );
}
