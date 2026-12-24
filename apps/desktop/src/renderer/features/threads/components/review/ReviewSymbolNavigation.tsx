import { useNotification } from "@renderer/features/app/components/Notification";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReviewSymbolRequest, ReviewSymbolResult } from "@shared/workspace/projectReview";
import { navigateReviewSymbol } from "@renderer/services/conversations/projectReview";
import "./review-navigation.css";

export type ReviewLine = { number?: number; kind?: string; text: string };
const identifier = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;
const keyword =
  /^(?:async|await|break|case|class|const|continue|default|else|export|extends|false|for|from|function|if|implements|import|interface|let|new|null|return|this|true|type|var|void|while)$/u;

export function ReviewSymbolNavigation({
  workspacePath,
  path,
  rows,
}: {
  workspacePath: string;
  path: string;
  rows: ReviewLine[];
}) {
  const [expanded, setExpanded] = useState(false);
  const symbols = useMemo(
    () =>
      expanded
        ? rows.flatMap((row) => {
            const line = row.number;
            if (!line || row.kind === "delete" || row.text.length > 4096) return [];
            return [...row.text.matchAll(identifier)]
              .filter((match) => !keyword.test(match[0]))
              .map((match) => ({
                name: match[0],
                line,
                column: match.index + 1,
                lineText: row.text,
              }));
          })
        : [],
    [expanded, rows],
  );
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState<ReviewSymbolResult>();
  const [selected, setSelected] = useState(0);
  const [notice, notify] = useNotification();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  useLayoutEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  function clear() {
    sequence.current++;
    setResult(undefined);
    setSelected(0);
    setMessage("");
    notify();
    setBusy(false);
  }
  async function query(action: ReviewSymbolRequest["action"]) {
    const symbol = symbols[index];
    if (!symbol) return;
    clear();
    const id = sequence.current;
    setBusy(true);
    try {
      const response = await navigateReviewSymbol({
        workspacePath,
        path,
        action,
        line: symbol.line,
        column: symbol.column,
        lineText: symbol.lineText,
      });
      if (id !== sequence.current) return;
      setResult(response);
      setMessage(
        (response.locations.length
          ? "找到 " + response.locations.length + " 个位置。"
          : "未找到匹配位置。") + (response.partial ? "仅显示已读取的部分项目结果。" : ""),
      );
    } catch {
      if (id === sequence.current) notify("查询失败，请确认项目、文件内容和代码导航设置后重试。");
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  const location = result?.locations[selected];
  return (
    <details
      className="review-symbol-navigation"
      onToggle={(e) => {
        const open = e.currentTarget.open;
        setExpanded(open);
        if (!open) clear();
      }}
    >
      <summary>代码导航</summary>
      {notice}
      {expanded && (
        <div className="review-symbol-controls">
          {symbols.length ? (
            <>
              <label>
                符号{" "}
                <select
                  value={index}
                  onChange={(e) => {
                    clear();
                    setIndex(Number(e.target.value));
                  }}
                >
                  {symbols.map((symbol, i) => (
                    <option key={i} value={i}>
                      {symbol.name} · {symbol.line}:{symbol.column}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" disabled={busy} onClick={() => void query("definition")}>
                转到定义
              </button>
              <button type="button" disabled={busy} onClick={() => void query("references")}>
                查找引用
              </button>
            </>
          ) : (
            <span>变更后的行中没有可查询的符号。</span>
          )}
          <span role="status">{busy ? "正在查询…" : message}</span>
          {location && (
            <div className="review-symbol-result">
              <label>
                位置{" "}
                <select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
                  {result!.locations.map((loc, i) => (
                    <option key={i} value={i}>
                      {loc.path}:{loc.line}:{loc.column}
                    </option>
                  ))}
                </select>
              </label>
              <pre tabIndex={0} aria-label="只读源码">
                {location.context.map((text, i) => {
                  const line = location.startLine + i;
                  const content = line + "  " + text + "\n";
                  return line === location.line ? <mark key={line}>{content}</mark> : content;
                })}
              </pre>
            </div>
          )}
        </div>
      )}
    </details>
  );
}
