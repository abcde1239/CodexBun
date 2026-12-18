import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { WorkspaceThreads } from "../../../../shared/workspace/workspace.ts";
import { isId, isRecord, type Thread, type ThreadCatalog } from "./catalog.ts";

const MAX_SIDEBAR_ROWS = 50;
const MAX_SIDEBAR_ID_LENGTH = 128;
const MAX_SIDEBAR_BYTES = 48 * 1024;

function isSidebarId(value: unknown): value is string {
  return isId(value) && value.length <= MAX_SIDEBAR_ID_LENGTH;
}

export function readSidebarIds(file: string, project: string): string[] | undefined {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const fd = openSync(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_SIDEBAR_BYTES) return;
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) return;
    const data: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
    );
    if (
      !isRecord(data) ||
      data.version !== 1 ||
      data.projectKey !== project ||
      !Array.isArray(data.ids) ||
      data.ids.length > MAX_SIDEBAR_ROWS ||
      !data.ids.every(isSidebarId) ||
      new Set(data.ids).size !== data.ids.length
    )
      return;
    return data.ids;
  } finally {
    closeSync(fd);
  }
}

export function captureSidebarSnapshot(project: string, catalog: ThreadCatalog) {
  const ids: string[] = [];
  const active = catalog.activeThreadId;
  for (let i = catalog.threads.length - 1; i >= 0 && ids.length < MAX_SIDEBAR_ROWS; i--) {
    const { id } = catalog.threads[i]!;
    if (isSidebarId(id)) ids.push(id);
  }
  if (isSidebarId(active) && !ids.includes(active) && catalog.threads.some((t) => t.id === active))
    ids.splice(MAX_SIDEBAR_ROWS - 1, 1, active);
  // Without verified account identity, do not persist discovery or its titles.
  if (ids.length) return { version: 1, projectKey: project, ids: ids.reverse() };
}

export function previewFromCatalog(catalog: ThreadCatalog, ids: string[]): WorkspaceThreads | null {
  const included = new Set(ids);
  const local = new Map(
    catalog.threads.filter((row) => included.has(row.id)).map((row) => [row.id, row]),
  );
  const overrides = new Map(
    catalog.overrides?.filter((row) => local.has(row.id)).map((row) => [row.id, row]),
  );
  const threads: Thread[] = [];
  const archivedThreads: Thread[] = [];
  for (const id of ids) {
    const row = local.get(id);
    if (!row) continue;
    const override = overrides.get(id);
    const target = override?.archivedTitle === undefined ? threads : archivedThreads;
    // archivedTitle can come from discovery. Only use local binding/rename titles.
    target.push({ id, title: override?.title ?? row.title });
  }
  if (!threads.length && !archivedThreads.length) return null;
  return {
    activeThreadId: threads.some((row) => row.id === catalog.activeThreadId)
      ? catalog.activeThreadId
      : null,
    threads,
    ...(archivedThreads.length ? { archivedThreads } : {}),
  };
}
