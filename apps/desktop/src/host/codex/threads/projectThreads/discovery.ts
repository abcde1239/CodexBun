import { realpath } from "node:fs/promises";
import { isAbsolute, parse } from "node:path";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { openAppServer } from "../../client/appServer.ts";

const sources = ["cli", "vscode", "appServer"];
// App Server records clientInfo.name as the originator. An unbound legacy
// CodexBun side chat is also an appServer thread and must not enter main chat.
const desktopOriginators = new Set([
  "Codex Desktop",
  "codex_desktop",
  "codex_atlas",
  "codex_work_desktop",
  "codex_chatgpt_desktop",
]);
const pageSize = 50;
const maxPages = 10;

type Thread = WorkspaceThreads["threads"][number];

type ResolvedPaths = Map<string, Promise<string | undefined>>;

export async function matchesWorkspace(cwd: unknown, workspace: string, paths?: ResolvedPaths) {
  if (
    typeof cwd !== "string" ||
    !isAbsolute(cwd) ||
    (process.platform === "win32" && parse(cwd).root.length < 2)
  )
    return false;
  let resolved = paths?.get(cwd);
  if (!resolved) {
    resolved = realpath(cwd).catch(() => undefined);
    paths?.set(cwd, resolved);
  }
  return (await resolved) === workspace;
}

export function threadTitle(name: unknown, preview: unknown) {
  const title = [name, preview].find(
    (value): value is string => typeof value === "string" && !!value.trim(),
  );
  return (
    Array.from(title?.trim().split(/[\r\n\u2028\u2029]/u, 1)[0] ?? "")
      .slice(0, 48)
      .join("")
      .trimEnd() || "未命名会话"
  );
}

export async function readRow(
  value: unknown,
  workspace: string,
  bound = false,
  paths?: ResolvedPaths,
): Promise<Thread | undefined> {
  if (!value || typeof value !== "object") return;
  const {
    id,
    cwd,
    name,
    preview,
    source,
    originator,
    ephemeral,
    archived,
    parentThreadId,
    attachedToThreadId,
    updatedAt,
  } = value as Record<string, unknown>;
  if (
    !isCodexThreadId(id) ||
    ephemeral !== false ||
    (archived !== undefined && archived !== false) ||
    parentThreadId != null ||
    attachedToThreadId != null ||
    (source !== "cli" &&
      source !== "vscode" &&
      (source !== "appServer" ||
        typeof originator !== "string" ||
        !(desktopOriginators.has(originator) || (bound && originator === "codexBun"))))
  )
    return;
  if (!(await matchesWorkspace(cwd, workspace, paths))) return;
  return {
    id,
    title: threadTitle(name, preview),
    ...(typeof updatedAt === "number" && Number.isSafeInteger(updatedAt) && updatedAt >= 0
      ? { updatedAt }
      : {}),
  };
}

export async function listProjectThreadScan(
  server: Awaited<ReturnType<typeof openAppServer>>,
  workspace: string,
  signal: AbortSignal,
  threadId?: string,
  bound = false,
  projectId?: string,
  importing = false,
  indexed = false,
): Promise<{ threads: Thread[]; reachedScanLimit: boolean }> {
  const threads = new Map<string, Thread>();
  const cursors = new Set<string>();
  const paths: ResolvedPaths = new Map();
  let cursor: string | undefined;
  for (let count = 0; count < maxPages; count++) {
    signal.throwIfAborted();
    const page = await server.request("thread/list", {
      cwd: workspace,
      ...(projectId || importing ? { modelProviders: [] } : {}),
      sourceKinds: sources,
      archived: false,
      currentAccountOnly: true,
      sortKey: "updated_at",
      limit: pageSize,
      ...(indexed && !threadId && !importing ? { useStateDbOnly: true } : {}),
      ...(threadId ? { includedThreadIds: [threadId] } : {}),
      // A locally registered chat can predate the active provider. Keep account,
      // project, source and exact-ID filters when checking that known chat.
      ...(bound && threadId ? { modelProviders: [] } : {}),
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(page?.data)) throw new Error("Invalid project thread page");
    const candidates = threadId
      ? page.data.filter((value: unknown) => (value as { id?: unknown } | null)?.id === threadId)
      : page.data;
    for (const row of await Promise.all(
      candidates
        .filter(
          (row: { projectId?: unknown; originator?: unknown } | null) =>
            !projectId ||
            row?.projectId === projectId ||
            (row?.projectId == null && row?.originator !== "codexBun"),
        )
        .map((value: { projectId?: unknown } | null) =>
          readRow(
            value,
            workspace,
            bound || (importing && !!projectId && value?.projectId === projectId),
            paths,
          ),
        ),
    )) {
      if (row && !threads.has(row.id)) threads.set(row.id, row);
    }
    if (page.nextCursor == null || (threadId && threads.has(threadId))) {
      signal.throwIfAborted();
      return { threads: [...threads.values()], reachedScanLimit: false };
    }
    if (typeof page.nextCursor !== "string" || !page.nextCursor || cursors.has(page.nextCursor))
      throw new Error("Invalid project thread cursor");
    cursor = page.nextCursor;
    cursors.add(cursor);
  }
  signal.throwIfAborted();
  return { threads: [...threads.values()], reachedScanLimit: true };
}

export async function listProjectThreads(...args: Parameters<typeof listProjectThreadScan>) {
  return (await listProjectThreadScan(...args)).threads;
}

async function indexedThreads(
  server: Parameters<typeof listProjectThreads>[0],
  workspace: string,
  signal: AbortSignal,
  projectId?: string,
) {
  const rows = await listProjectThreads(
    server,
    workspace,
    signal,
    undefined,
    false,
    projectId,
    false,
    true,
  ).catch((error: unknown) => {
    if (
      error instanceof Error &&
      /unknown field|invalid params|useStateDbOnly/i.test(error.message)
    )
      return undefined;
    throw error;
  });
  signal.throwIfAborted();
  // Empty or unsupported indexes need repair. Imports and explicit scans always use discovery.
  return rows?.length
    ? rows
    : listProjectThreads(server, workspace, signal, undefined, false, projectId);
}

export async function fetchIndexedThreads(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  projectId?: string,
) {
  const { server, signal } = await openProjectThreadScanner(workspace, binary, owner);
  try {
    return await indexedThreads(server, workspace, signal, projectId);
  } finally {
    await server.close();
  }
}

async function openProjectThreadScanner(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  purpose?: "thread-preview",
) {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(10_000)]);
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    ...(purpose ? { purpose } : {}),
    onNotification() {},
    onDisconnect() {},
  });
  return { server, signal };
}

// The window owns the complete resource lifetime even after it receives rows.
export function startWindowProjectThreadScan(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  projectId: string | undefined,
) {
  const result = Promise.withResolvers<Thread[]>();
  const settled = (async () => {
    let scanner: Awaited<ReturnType<typeof openProjectThreadScanner>> | undefined;
    try {
      scanner = await openProjectThreadScanner(workspace, binary, owner);
      const { server, signal } = scanner;
      result.resolve(await indexedThreads(server, workspace, signal, projectId));
    } catch (error) {
      result.reject(error);
    } finally {
      await scanner?.server.close();
    }
  })();
  return { rows: result.promise, settled };
}

export async function fetchProjectThreadScan(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  threadId?: string,
  purpose?: "thread-preview",
  bound = false,
  projectId?: string,
  importing = false,
) {
  const { server, signal } = await openProjectThreadScanner(workspace, binary, owner, purpose);
  try {
    return await listProjectThreadScan(
      server,
      workspace,
      signal,
      threadId,
      bound,
      projectId,
      importing,
    );
  } finally {
    await server.close();
  }
}

export async function fetchProjectThreads(...args: Parameters<typeof fetchProjectThreadScan>) {
  return (await fetchProjectThreadScan(...args)).threads;
}
