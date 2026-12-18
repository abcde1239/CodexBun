import type { FileChange } from "@shared/conversation/conversation";
import { numberedGitPatch } from "@renderer/features/git/utils/numberedGitPatch";
import { ReviewSymbolNavigation, type ReviewLine } from "./ReviewSymbolNavigation";

function codeTokens(text: string, extension: string) {
  if (!/^(?:[cm]?[jt]sx?|json)$/iu.test(extension) || text.length > 1500) return text;
  const tokens = text.split(
    /(\/\/.*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:import|export|from|const|let|function|return|if|else|type|interface|async|await|true|false|null|\d+)\b)/gu,
  );
  return tokens.map((token, i) => {
    if (i % 2 === 0) return token;
    const kind = token.startsWith("//") ? "comment" : /^['"]/u.test(token) ? "string" : "keyword";
    return (
      <span key={i} data-token={kind}>
        {token}
      </span>
    );
  });
}

export function ReviewCode({
  change,
  extension,
  navigation,
}: {
  change: FileChange;
  extension: string;
  navigation?: { workspacePath: string; path: string };
}) {
  const { diff, operation } = change;
  if (!diff) return <p>{operation === "add" ? "空文件" : "未提供变更内容"}</p>;
  let rows: ReviewLine[];
  if (operation === "update") {
    const patch = numberedGitPatch(diff, false);
    if (!patch) return <pre className="review-raw">{diff}</pre>;
    rows = [];
    for (const row of patch) {
      if (row.kind === "hunk" && rows.length) rows.push({ text: "⋯" });
      if (row.old !== undefined || row.next !== undefined) {
        rows.push({
          number: row.next ?? row.old,
          kind: row.kind,
          text: row.text.slice(1).replace(/\r?\n$/u, ""),
        });
      }
    }
  } else {
    const lines = diff.split(/\r\n|\r|\n/u, 401);
    if (lines.length > 400 || diff.length > 65536)
      return (
        <pre className="review-raw" data-kind={operation}>
          {diff}
        </pre>
      );
    if (lines.at(-1) === "") lines.pop();
    rows = lines.map((text, i) => ({ number: i + 1, kind: operation, text }));
  }
  return (
    <>
      {navigation && (
        <ReviewSymbolNavigation
          key={JSON.stringify([navigation.workspacePath, navigation.path, operation, diff])}
          {...navigation}
          rows={rows}
        />
      )}
      <div className="review-code" tabIndex={0} role="region" aria-label="变更代码">
        <div>
          {rows.map((row, i) => (
            <div key={i} className="review-code-line" data-kind={row.kind}>
              <span className="review-line-number">{row.number}</span>
              <code>{codeTokens(row.text, extension)}</code>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
