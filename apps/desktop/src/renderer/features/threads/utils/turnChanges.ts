import type { FileChange } from "@shared/conversation/conversation";
import { numberedGitPatch } from "@renderer/features/git/utils/numberedGitPatch";
import type { ChatItem } from "./timelineItems";

type LineCount = { added: number; removed: number };
export type EditedFile = { path: string; lines?: LineCount; changes: FileChange[] };

export function turnChangePath(path: string, workspacePath?: string) {
  if (workspacePath === undefined) return path;
  const value = path.replaceAll("\\", "/").replace(/^\.\//u, "");
  const root = workspacePath.replaceAll("\\", "/").replace(/\/+$/u, "");
  const windows = /^[a-z]:\/|^\/\//iu.test(root);
  const relative = windows
    ? value.toLowerCase().startsWith(root.toLowerCase() + "/")
    : value.startsWith(root + "/");
  return relative ? value.slice(root.length + 1) : value;
}

export function lineCount(change: FileChange): LineCount | undefined {
  if (change.operation !== "update") {
    // The App Server serializes add/delete payloads as literal file contents.
    const lines = change.diff.match(/\r\n|\r|\n/gu)?.length ?? 0;
    const count = lines + Number(change.diff.length > 0 && !/[\r\n]$/u.test(change.diff));
    return change.operation === "add" ? { added: count, removed: 0 } : { added: 0, removed: count };
  }
  const rows = numberedGitPatch(change.diff, false);
  if (rows) {
    return {
      added: rows.filter((row) => row.kind === "add").length,
      removed: rows.filter((row) => row.kind === "delete").length,
    };
  }
}

export function summarizeTurnChanges(items: readonly ChatItem[], workspacePath: string) {
  const byPath = new Map<string, EditedFile>();
  let hasRecords = false;
  for (const item of items) {
    if (item.kind !== "fileChange") continue;
    hasRecords = true;
    if (!item.final || item.status !== "completed") continue;
    for (const change of item.changes) {
      const path = turnChangePath(change.path, workspacePath);
      if (!path) continue;
      const existing = byPath.get(path);
      const lines = lineCount(change);
      const changes = existing?.changes ?? [];
      changes.push(change);
      byPath.set(path, {
        path,
        changes,
        lines: !existing
          ? lines
          : existing.lines && lines
            ? {
                added: existing.lines.added + lines.added,
                removed: existing.lines.removed + lines.removed,
              }
            : undefined,
      });
    }
  }
  const files = [...byPath.values()];
  const lines =
    files.length > 0 && files.every((file) => file.lines)
      ? files.reduce(
          (sum, file) => ({
            added: sum.added + (file.lines?.added ?? 0),
            removed: sum.removed + (file.lines?.removed ?? 0),
          }),
          { added: 0, removed: 0 },
        )
      : undefined;
  return { hasRecords, files, lines };
}
