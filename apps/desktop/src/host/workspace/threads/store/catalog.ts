import type { ThreadAction } from "../../../../shared/workspace/workspace.ts";

export type Thread = { id: string; title: string };
// archivedTitle is both the archive marker and an offline display fallback.
type ThreadOverride = { id: string; title?: string; archivedTitle?: string };
export type ThreadCatalog = {
  migratedFrom?: { sourceId: string; id: string }[];
  activeThreadId: string | null;
  threads: Thread[];
  overrides?: ThreadOverride[];
};

export function isRecord(data: unknown): data is Record<string, unknown> {
  return data !== null && typeof data === "object" && !Array.isArray(data);
}

export function isId(id: unknown): id is string {
  return typeof id === "string" && !!id.trim();
}

export function shortTitle(number: number, title?: string) {
  // Codex owns transcripts. At most one short line can enter the catalog.
  const line = title?.split(/[\r\n\u2028\u2029]/u, 1)[0]?.trim();
  return line ? Array.from(line).slice(0, 48).join("").trimEnd() : `会话 ${number}`;
}

// Unicode dot counts code points (including lone surrogates) and excludes all four line terminators.
const savedTitle = /^.{1,48}$/u;

function isShortTitle(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 96 &&
    value.trim() === value &&
    savedTitle.test(value)
  );
}

function readOverrides(value: unknown): ThreadOverride[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("Invalid saved workspace thread overrides");
  const ids = new Set<string>();
  return value.map((entry: unknown) => {
    if (!isRecord(entry) || !isId(entry.id) || ids.has(entry.id))
      throw new Error("Invalid saved workspace thread override");
    const { id, title, archivedTitle } = entry;
    if (
      (title === undefined && archivedTitle === undefined) ||
      (title !== undefined && !isShortTitle(title)) ||
      (archivedTitle !== undefined && !isShortTitle(archivedTitle))
    )
      throw new Error("Invalid saved workspace thread override");
    ids.add(id);
    return {
      id,
      ...(typeof title === "string" ? { title } : {}),
      ...(typeof archivedTitle === "string" ? { archivedTitle } : {}),
    };
  });
}

export function isArchived(catalog: ThreadCatalog, id: string) {
  return catalog.overrides?.some((entry) => entry.id === id && entry.archivedTitle !== undefined);
}

export function readCatalog(data: unknown, path: string): ThreadCatalog {
  if (data === undefined) return { activeThreadId: null, threads: [] };
  if (!isRecord(data) || data.path !== path)
    throw new Error("Invalid saved workspace thread binding");
  if (!("threads" in data) && !("activeThreadId" in data) && isId(data.threadId)) {
    // Read-only compatibility: migrate in place only when an explicit mutation commits.
    return {
      activeThreadId: data.threadId,
      threads: [{ id: data.threadId, title: shortTitle(1) }],
    };
  }
  const { threads, activeThreadId } = data;
  if (!Array.isArray(threads)) throw new Error("Invalid saved workspace thread catalog");
  const ids = new Set<string>();
  const entries = threads.map((entry: unknown) => {
    if (!isRecord(entry) || !isId(entry.id) || ids.has(entry.id) || !isShortTitle(entry.title)) {
      throw new Error("Invalid saved workspace thread entry");
    }
    ids.add(entry.id);
    return { id: entry.id, title: entry.title };
  });
  if (activeThreadId !== null && (!isId(activeThreadId) || !ids.has(activeThreadId)))
    throw new Error("Invalid saved workspace thread selection");
  const overrides = readOverrides(data.overrides);
  const migratedFrom = data.migratedFrom;
  if (
    migratedFrom !== undefined &&
    (!Array.isArray(migratedFrom) ||
      !migratedFrom.every((entry) => isRecord(entry) && isId(entry.sourceId) && isId(entry.id)))
  ) {
    throw new Error("Invalid saved migration receipts");
  }
  return {
    activeThreadId,
    threads: entries,
    ...(overrides?.length ? { overrides } : {}),
    ...(migratedFrom?.length ? { migratedFrom } : {}),
  };
}

export function applyThreadAction(
  catalog: ThreadCatalog,
  id: string,
  action: ThreadAction,
  discovered?: Thread,
) {
  const overrides = catalog.overrides ?? [];
  const previous = overrides.find((entry) => entry.id === id);
  const known =
    catalog.threads.find((row) => row.id === id) ??
    (discovered?.id === id ? discovered : undefined);
  const archived = previous?.archivedTitle !== undefined;
  let next: ThreadOverride | undefined;
  switch (action?.kind) {
    case "rename": {
      if (archived || !known) throw new Error("此会话不可重命名，请刷新列表或先恢复。");
      const title = typeof action.title === "string" ? action.title.trim() : "";
      if (!isShortTitle(title) || /[\r\n\u2028\u2029]/u.test(action.title))
        throw new Error("会话名称须为 1–48 个字符，且不能换行。");
      next = { id, title };
      break;
    }
    case "archive":
      if (catalog.activeThreadId === id) throw new Error("请先切换到其他会话，再归档此会话。");
      if (!known || archived) throw new Error("此会话不可归档，请刷新列表。");
      next = {
        ...previous,
        id,
        archivedTitle: previous?.title ?? shortTitle(1, known.title),
      };
      break;
    case "restore":
      if (!archived) throw new Error("此会话未归档，请刷新列表。");
      if (previous?.title !== undefined) next = { id, title: previous.title };
      break;
    default:
      throw new Error("不支持此会话操作。");
  }
  const updated = overrides.filter((entry) => entry.id !== id);
  if (next) updated.push(next);
  if (updated.length) catalog.overrides = updated;
  else delete catalog.overrides;
}
