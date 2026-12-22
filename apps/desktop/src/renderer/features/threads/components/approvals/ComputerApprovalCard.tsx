import { Notification } from "@renderer/features/app/components/Notification";
import { computerApproval as messages } from "../../locale";
import { useEffect, useId, useRef, useState } from "react";
import {
  matchesComputerApproval,
  type ComputerApprovalAnswer,
  type ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import {
  computerApprovalButtonLabel,
  computerApprovalCapabilities,
} from "@codexbun/presentation/computerApproval";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";

export function ComputerApprovalCard({
  request,
  reason,
  details,
  editingDraft,
  onDecide,
}: {
  request: ComputerApprovalRequest;
  reason: string | null;
  details: string;
  editingDraft?: boolean;
  onDecide: (decision: "accept" | "decline", answer?: ComputerApprovalAnswer) => Promise<void>;
}) {
  const heading = useId();
  const root = useRef<HTMLElement>(null);
  const onceButton = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (request.expiresAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request.expiresAt]);
  useEffect(() => {
    const active = document.activeElement;
    if (
      !document.hasFocus() ||
      !(
        active === document.body ||
        (active instanceof HTMLTextAreaElement && active.closest(".chat-composer") && !active.value)
      )
    )
      return;
    if (editingDraft) root.current?.focus({ preventScroll: true });
    else onceButton.current?.focus({ preventScroll: true, focusVisible: false });
  }, [editingDraft]);

  const once = { version: 1, scope: "once" } as const;
  const task = { version: 1, scope: "task" } as const;
  const chat = { version: 1, scope: "chat" } as const;
  const session = { version: 1, scope: "session" } as const;
  const stopped = request.expiresAt !== undefined && now >= request.expiresAt;
  const capabilities = computerApprovalCapabilities(request);
  const canApproveTask = matchesComputerApproval(request, task);

  async function answer(scoped?: ComputerApprovalAnswer) {
    if (locked.current || (scoped && (stopped || !matchesComputerApproval(request, scoped))))
      return;
    locked.current = true;
    setSending(true);
    setError("");
    try {
      await onDecide(scoped ? "accept" : "decline", scoped);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      locked.current = false;
      setSending(false);
    }
  }

  return (
    <section
      className="file-approval composer-input computer-approval"
      tabIndex={-1}
      ref={root}
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && !event.repeat) {
          const open = root.current?.querySelector<HTMLDetailsElement>("details[open]");
          event.stopPropagation();
          event.preventDefault();
          if (open) {
            open.open = false;
            open.querySelector("summary")?.focus();
          } else void answer();
        }
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
    >
      <header className="approval-header">
        <span className="approval-kind">
          <ToolIcon name="terminal" />
          {messages.kind}
        </span>
        <h4 id={heading} dir="auto">
          {reason || messages.heading}
        </h4>
      </header>
      <div className="computer-approval-context">
        <p>{messages.target(<bdi>{request.target}</bdi>)}</p>
        <p className="computer-approval-emphasis">{messages.capabilities(capabilities)}</p>
        {request.recipient && (
          <p className="computer-approval-emphasis">
            {messages.recipient(<bdi>{request.recipient}</bdi>)}
          </p>
        )}
        {request.purpose && request.purpose !== reason?.trim() && (
          <p>{messages.purpose(<bdi>{request.purpose}</bdi>)}</p>
        )}
        {details &&
          details.trim() !== reason?.trim() &&
          details.trim() !== request.purpose?.trim() && (
            <details
              className="approval-reason"
              open={
                request.capabilities.some((item) => item === "draft" || item === "submit") ||
                undefined
              }
            >
              <summary>{messages.details}</summary>
              <pre dir="auto">{details}</pre>
            </details>
          )}
      </div>
      {request.scopes.includes("chat") && (
        <details className="approval-reason computer-approval-scopes">
          <summary>{messages.moreScopes}</summary>
          <p>{messages.chatScope}</p>
          <button type="button" disabled={sending || stopped} onClick={() => void answer(chat)}>
            {computerApprovalButtonLabel("chat")}
          </button>
        </details>
      )}
      {request.scopes.includes("session") && (
        <p className="computer-approval-context" id={heading + "-session"}>
          {messages.sessionScope}
        </p>
      )}
      <div className="file-approval-actions">
        <button type="button" disabled={sending} onClick={() => void answer()}>
          {messages.declineAndStop} <kbd aria-hidden="true">Esc</kbd>
        </button>
        <button
          type="button"
          ref={onceButton}
          className={request.scopes.includes("task") ? undefined : "approval-accept"}
          disabled={sending || stopped || !matchesComputerApproval(request, once)}
          onClick={() => void answer(once)}
        >
          {computerApprovalButtonLabel("once")}
        </button>
        {request.scopes.includes("session") && (
          <button
            type="button"
            aria-describedby={heading + "-session"}
            disabled={sending || stopped || !matchesComputerApproval(request, session)}
            onClick={() => void answer(session)}
          >
            {computerApprovalButtonLabel("session")}
          </button>
        )}
        {request.scopes.includes("task") && (
          <button
            type="button"
            className="approval-accept"
            disabled={sending || stopped || !canApproveTask}
            onClick={() => void answer(task)}
          >
            {computerApprovalButtonLabel("task")}
          </button>
        )}
      </div>
      {stopped && <p role="status">{messages.expired}</p>}
      {error && <Notification type="error">{error}</Notification>}
    </section>
  );
}
