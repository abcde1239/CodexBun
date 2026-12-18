// The Git panel previews one tracked file. Unknown formats remain readable as raw text.
const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/u;
const metadata =
  /^(?:diff --git |index |old mode |new mode |new file mode |deleted file mode |--- |\+\+\+ )/u;
type Row = { text: string; kind?: "add" | "delete" | "hunk"; old?: number; next?: number };

export function numberedGitPatch(text: string, truncated: boolean): Row[] | undefined {
  if (truncated || text.length > 65_536) return;
  const lines = text.split(/(?<=\n)/u, 401);
  if (lines.length > 400) return;
  const rows: Row[] = [];
  let old = 0,
    next = 0,
    oldLeft = 0,
    newLeft = 0;
  let hasHunk = false,
    afterBody = false;
  for (const text of lines) {
    const line = text.replace(/\r?\n$/u, "");
    const row: Row = { text };
    const range = header.exec(line);
    if (range) {
      if (oldLeft || newLeft) return;
      const a = Number(range[1]),
        b = Number(range[3]),
        ac = Number(range[2] ?? 1),
        bc = Number(range[4] ?? 1);
      // Empty ranges denote a boundary after the indicated line; never print a line zero.
      if (
        (!ac && !bc) ||
        (!a && ac) ||
        (!b && bc) ||
        !Number.isSafeInteger(a + ac) ||
        !Number.isSafeInteger(b + bc)
      )
        return;
      const oldStart = ac ? a : a + 1,
        newStart = bc ? b : b + 1;
      if (
        !Number.isSafeInteger(oldStart) ||
        !Number.isSafeInteger(newStart) ||
        (hasHunk && (oldStart < old || newStart < next))
      )
        return;
      old = oldStart;
      next = newStart;
      oldLeft = ac;
      newLeft = bc;
      hasHunk = true;
      afterBody = false;
      row.kind = "hunk";
    } else if (line === "\\ No newline at end of file" && afterBody) {
      afterBody = false;
    } else if (!hasHunk && metadata.test(line)) {
      // No coordinates on file headers, index or mode metadata.
    } else {
      if (line[0] === " " && oldLeft && newLeft) {
        row.old = old++;
        row.next = next++;
        oldLeft--;
        newLeft--;
      } else if (line[0] === "-" && oldLeft) {
        row.kind = "delete";
        row.old = old++;
        oldLeft--;
      } else if (line[0] === "+" && newLeft) {
        row.kind = "add";
        row.next = next++;
        newLeft--;
      } else return;
      afterBody = true;
    }
    rows.push(row);
  }
  if (hasHunk && !oldLeft && !newLeft) return rows;
}

/** Pair edits by position within a single consecutive replacement run, not by similarity. */
export function splitGitPatch(rows: Row[]) {
  type Cell = { row: Row; noNewline?: true };
  const result: Array<{ old?: Cell; next?: Cell } | { full: Row }> = [];
  let old: Cell[] = [];
  let next: Cell[] = [];
  let previous: Cell | undefined;
  function flush() {
    for (let i = 0; i < Math.max(old.length, next.length); i++) {
      result.push({ old: old[i], next: next[i] });
    }
    old = [];
    next = [];
    previous = undefined;
  }
  for (const row of rows) {
    if (row.kind === "delete" || row.kind === "add") {
      previous = { row };
      (row.kind === "delete" ? old : next).push(previous);
    } else if (previous && row.text.startsWith("\\ No newline at end of file")) {
      previous.noNewline = true;
      previous = undefined;
    } else {
      flush();
      if (row.old !== undefined && row.next !== undefined)
        result.push({ old: { row }, next: { row } });
      else result.push({ full: row });
    }
  }
  flush();
  return result;
}
