import { memo } from "react";
import type { FileChange } from "@shared/conversation/conversation.ts";

const maxLines = 400;
const maxLength = 64 * 1024;
const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?=\s|$)/;

function highlighted(diff: string) {
  if (diff.length > maxLength) return diff;
  // Split after each terminator, never between CR and LF. Inline spans add no line breaks.
  const lines = diff.split(/(?<=\n)|(?<=\r)(?!\n)/u, maxLines + 1);
  if (lines.length > maxLines) return diff;
  // With no hunk range, only recognize a bare fragment if none of it resembles a file header.
  const fragment = lines.every(
    (line) => /^[ +-]/.test(line) && !/^(?:---|\+\+\+)(?:\s|$)/.test(line),
  );
  let oldRemaining = 0;
  let newRemaining = 0;
  return lines.map((line, index) => {
    let kind: "hunk" | "add" | "delete" | undefined;
    const range = hunkHeader.exec(line);
    if (range) {
      oldRemaining = Number(range[1] ?? 1);
      newRemaining = Number(range[2] ?? 1);
      kind = "hunk";
    } else if (line.startsWith("+") && (fragment || newRemaining > 0)) {
      if (!fragment) newRemaining--;
      kind = "add";
    } else if (line.startsWith("-") && (fragment || oldRemaining > 0)) {
      if (!fragment) oldRemaining--;
      kind = "delete";
    } else if (line.startsWith(" ") && oldRemaining > 0 && newRemaining > 0) {
      oldRemaining--;
      newRemaining--;
    } else if (!line.startsWith("\\ No newline at end of file")) {
      oldRemaining = newRemaining = 0;
    }
    return kind ? (
      <span key={index} data-diff-line={kind}>
        {line}
      </span>
    ) : (
      line
    );
  });
}

export const FileDiff = memo(function FileDiff({
  operation,
  diff,
}: Pick<FileChange, "operation" | "diff">) {
  return (
    <pre
      aria-label={operation === "update" ? "文件差异" : "变更文件内容"}
      data-operation={operation}
    >
      {operation === "update" ? highlighted(diff) : diff}
    </pre>
  );
});
