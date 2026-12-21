import { Notification } from "@renderer/features/app/components/Notification";
import { markdownReader as text } from "../locale";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

type Kind = "table" | "code";
function Glyph({ kind }: { kind: "copy" | "expand" | "close" | "ok" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === "copy" ? (
        <>
          <rect x="4" y="8" width="12" height="13" rx="2.5" />
          <path d="M8 8V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
        </>
      ) : (
        <path
          d={
            kind === "expand"
              ? "M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"
              : kind === "ok"
                ? "m4 12 5 5L20 6"
                : "m5 5 14 14m0-14L5 19"
          }
        />
      )}
    </svg>
  );
}
export function MarkdownBlock({ kind, children }: { kind: Kind; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLDialogElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<keyof typeof text.feedback | null>(null);
  useLayoutEffect(() => {
    if (open) reader.current?.showModal();
  }, [open]);
  useLayoutEffect(() => {
    if (feedback !== "copied") return;
    const timer = setTimeout(() => setFeedback(null), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    const table = body.current?.querySelector("table");
    const value = table
      ? Array.from(table.rows, (row) =>
          Array.from(row.cells, (cell) => cell.textContent).join("\t"),
        ).join("\n")
      : body.current?.querySelector("pre")?.textContent;
    if (value == null) return;
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  }
  const copyAction = (
    <button
      type="button"
      aria-label={text.blocks[kind].copy}
      data-hover-tag={text.blocks[kind].copy}
      onClick={copy}
    >
      <Glyph kind={feedback === "copied" ? "ok" : "copy"} />
    </button>
  );
  const notice =
    feedback === "failed" ? (
      <Notification type="error" onClose={() => setFeedback(null)}>
        {text.feedback.failed}
      </Notification>
    ) : (
      <span role="status" className="chat-sr-only">
        {feedback && text.feedback[feedback]}
      </span>
    );
  return (
    <div className="markdown-block" data-kind={kind}>
      <div ref={body}>{children}</div>
      <div className="markdown-block-actions">
        {copyAction}
        <button
          ref={expand}
          type="button"
          aria-label={text.blocks[kind].expand}
          data-hover-tag={text.blocks[kind].expand}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Glyph kind="expand" />
        </button>
      </div>
      {!open && notice}
      {open && (
        <dialog
          className="markdown-block-reader"
          ref={reader}
          aria-label={text.blocks[kind].expand}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.stopPropagation();
          }}
          onClose={() => {
            setOpen(false);
            expand.current?.focus({ preventScroll: true });
          }}
        >
          <header>
            <strong>{text.blocks[kind].heading}</strong>
            {copyAction}
            <button
              type="button"
              aria-label={text.closeReader}
              data-hover-tag={text.closeReader}
              data-hover-key="Esc"
              onClick={() => reader.current?.close()}
            >
              <Glyph kind="close" />
            </button>
          </header>
          {notice}
          <div
            className="markdown-reader-content"
            onClickCapture={(e) => {
              if (
                e.target instanceof Element &&
                e.target.closest(".markdown-project-file, .markdown-web-link")
              )
                reader.current?.close();
            }}
          >
            {children}
          </div>
        </dialog>
      )}
    </div>
  );
}
