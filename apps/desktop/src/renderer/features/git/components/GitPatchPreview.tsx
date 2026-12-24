import { gitMessages as copy } from "../locale";
import { memo, useMemo, useState, type CSSProperties } from "react";
import type { GitWorktreeDiff } from "@shared/git/gitWorktree";
import { numberedGitPatch, splitGitPatch } from "../utils/numberedGitPatch";
import "./git-patch-layout.css";

export const GitPatchPreview = memo(function GitPatchPreview({ text, truncated }: GitWorktreeDiff) {
  const [split, setSplit] = useState(false);
  const rows = useMemo(() => numberedGitPatch(text, truncated), [text, truncated]);
  if (!rows) return <pre aria-label={copy.fileDiff}>{text}</pre>;
  const digits = Math.max(
    2,
    ...rows.map((row) => String(Math.max(row.old ?? 0, row.next ?? 0)).length),
  );
  return (
    <>
      <button
        type="button"
        className="git-patch-layout-toggle"
        aria-pressed={split}
        onClick={() => setSplit(!split)}
      >
        {copy.sideBySide}
      </button>
      {split ? (
        <SplitPatch rows={rows} />
      ) : (
        <pre
          className="git-numbered-patch"
          aria-label={copy.numberedDiff}
          style={{ "--git-digits": `${digits}ch` } as CSSProperties}
        >
          {rows.map((row, i) => (
            <span key={i} className="git-patch-row" data-diff-line={row.kind}>
              <span
                className="git-patch-coordinates"
                role={row.old || row.next ? "img" : undefined}
                aria-label={
                  row.old || row.next
                    ? [row.old && copy.oldLine(row.old), row.next && copy.newLine(row.next)]
                        .filter(Boolean)
                        .join("，")
                    : undefined
                }
                aria-hidden={(!row.old && !row.next) || undefined}
              >
                <i data-number={row.old} />
                <i data-number={row.next} />
              </span>
              <span>{row.text}</span>
            </span>
          ))}
        </pre>
      )}
    </>
  );
});

function SplitPatch({ rows }: { rows: NonNullable<ReturnType<typeof numberedGitPatch>> }) {
  return (
    <div
      className="git-split-overflow"
      role="region"
      aria-label={copy.scrollSideBySide}
      tabIndex={0}
    >
      <table className="git-split-table" aria-label={copy.splitDiff}>
        <colgroup>
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">{copy.oldVersion}</th>
            <th scope="col">{copy.newVersion}</th>
          </tr>
        </thead>
        <tbody>
          {splitGitPatch(rows).map((pair, i) =>
            "full" in pair ? (
              <tr key={i}>
                <td colSpan={2} className="git-split-full" data-diff-line={pair.full.kind}>
                  {pair.full.text}
                </td>
              </tr>
            ) : (
              <tr key={i}>
                {(["old", "next"] as const).map((side) => {
                  const cell = pair[side];
                  return (
                    <td key={side} data-diff-line={cell?.row.kind}>
                      {cell && (
                        <div className="git-split-cell">
                          <span className="git-split-number">{cell.row[side]}</span>
                          <code>
                            {cell.row.text.replace(/\r?\n$/, "")}
                            {cell.noNewline && (
                              <span className="git-split-eof">\ No newline at end of file</span>
                            )}
                          </code>
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
