import type { FileChange } from "@shared/conversation/conversation.ts";

const maxBytes = 64 * 1024;
const maxLines = 400;
const textExtension = /\.(?:txt|md|markdown|csv|tsv|json|yaml|yml|toml|log)$/i;
const reservedName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.|$)/iu;

function safeTextPath(path: string) {
  if (path.length > 1024 || /[<>"|?*%\p{Cc}\p{Cf}\p{Cs}\ufffd]/u.test(path)) return false;
  if (/^[\\/]{2}|^\\/.test(path) || (path.includes("\\") && path.includes("/"))) return false;
  const parts = path.replace(/^(?:[a-z]:[\\/]|\/)/i, "").split(/[\\/]/);
  return (
    parts.every(
      (part) =>
        part &&
        !part.includes(":") &&
        !/^[\s.]$|^\s|[\s.]$/u.test(part) &&
        !reservedName.test(part),
    ) && textExtension.test(parts.at(-1) ?? "")
  );
}

function textBytes(text: string) {
  if (text.length > maxBytes || (text && !text.endsWith("\n"))) return;
  let lines = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === "\n" && ++lines > maxLines) return;
  if (/(?![\t\n]|\r\n)[\p{Cc}\p{Cs}]/u.test(text)) return;
  const bytes = Buffer.byteLength(text, "utf8");
  return bytes <= maxBytes ? bytes : undefined;
}

function hasOnlyKeys(value: unknown, keys: readonly string[]): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function pathKey(path: string) {
  return path.replaceAll("\\", "/").normalize("NFC").toLowerCase();
}

// Only the pinned, complete wire shape qualifies. Unknown metadata could indicate a
// partial representation; leave the ordinary patch projection unchanged in that case.
export function markWrittenTextSnapshots(item: unknown, changes: FileChange[]): FileChange[] {
  if (
    !hasOnlyKeys(item, ["id", "type", "status", "changes", "startedAtMs", "completedAtMs"]) ||
    changes.length > 64
  )
    return changes;
  const completeItem = item as { id?: unknown; changes?: unknown };
  if (
    typeof completeItem.id !== "string" ||
    !completeItem.id.trim() ||
    !Array.isArray(completeItem.changes)
  )
    return changes;

  const paths = new Set<string>();
  const candidates = new Set<FileChange>();
  let remaining = maxBytes;
  for (const [index, change] of changes.entries()) {
    const raw = completeItem.changes[index];
    if (
      !hasOnlyKeys(raw, ["path", "kind", "diff"]) ||
      !hasOnlyKeys(raw.kind, change.operation === "update" ? ["type", "move_path"] : ["type"])
    )
      return changes;
    const path = pathKey(change.path);
    if (paths.has(path)) return changes;
    paths.add(path);
    if (change.operation === "update" && change.movePath !== null) {
      const destination = pathKey(change.movePath);
      if (paths.has(destination)) return changes;
      paths.add(destination);
    }
    if (change.operation !== "add" || !safeTextPath(change.path)) continue;
    const bytes = textBytes(change.diff);
    if (bytes === undefined) continue;
    remaining -= bytes;
    candidates.add(change);
    if (remaining < 0 || candidates.size > 8) return changes;
  }
  if (!candidates.size) return changes;
  return changes.map((change) =>
    change.operation === "add" && candidates.has(change)
      ? { ...change, writtenTextSnapshot: true }
      : change,
  );
}
