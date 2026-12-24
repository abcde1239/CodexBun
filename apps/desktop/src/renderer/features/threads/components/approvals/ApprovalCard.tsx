import { Notification } from "@renderer/features/app/components/Notification";
import { approvalCard as messages } from "../../locale";
import { ChevronIcon } from "@renderer/features/app/components/ChevronIcon";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DecideCommandApproval } from "@shared/conversation/conversation.ts";
import type { PendingApproval } from "../../state/chatState";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { lineCount } from "../../utils/turnChanges";
import { FileChangeDetails } from "../review/FileChangeCard";
import type { HostApproval } from "@shared/conversation/hostApproval";
import {
  isComputerApprovalRequest,
  type ComputerApprovalAnswer,
} from "@codexbun/mobile-protocol/computerApproval";
import { ComputerApprovalCard } from "./ComputerApprovalCard";
type Approval = PendingApproval | HostApproval;
type PreviewApproval = Exclude<Approval, { type: "commandApprovalRequested" }>;
type ApprovalCardProps = {
  approval: Approval;
  editingDraft?: boolean;
  onDecide: (
    decision: DecideCommandApproval["decision"],
    answer?: ComputerApprovalAnswer,
  ) => Promise<void>;
};

function ApprovalCommand({ command }: { command: string }) {
  const id = useId();
  const content = useRef<HTMLPreElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element || expanded) return;
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [command, expanded]);
  return (
    <div
      className="approval-command"
      data-expanded={expanded}
      onKeyDown={(event) => {
        if (!expanded || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        toggle.current?.focus({ preventScroll: true });
      }}
    >
      <pre
        id={id}
        ref={content}
        dir="ltr"
        tabIndex={expanded ? 0 : undefined}
        role={expanded ? "region" : undefined}
        aria-label={expanded ? messages.fullCommand : undefined}
      >
        <code>{command}</code>
      </pre>
      {(overflow || expanded) && (
        <button
          ref={toggle}
          type="button"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? messages.collapseCommand : messages.expandCommand}
        </button>
      )}
    </div>
  );
}

function ApprovalPreview({ approval }: { approval: PreviewApproval }) {
  const id = useId();
  const heading = useId();
  const previewId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const file = approval.type === "fileApprovalRequested";
  const first = file ? approval.changes[0] : undefined;
  const stats = useMemo(() => first?.diff && lineCount(first), [first]);
  const title = file ? messages.filePreview : messages.details;
  const text = file ? (first?.path ?? messages.noFileDetails) : approval.details;
  return (
    <>
      <button
        type="button"
        className="approval-preview"
        ref={trigger}
        popoverTarget={id}
        aria-haspopup="dialog"
        aria-label={messages.viewDetails(title)}
        aria-describedby={previewId}
      >
        <code id={previewId}>{text}</code>
        {file && approval.changes.length > 1 ? (
          <span className="approval-file-count">{messages.fileCount(approval.changes.length)}</span>
        ) : stats ? (
          <span className="approval-line-count">
            <span>+{stats.added}</span> <span>−{stats.removed}</span>
          </span>
        ) : null}
        <span className="approval-detail-label">
          {messages.openDetails} <ChevronIcon />
        </span>
      </button>
      <div
        className="approval-details"
        popover="auto"
        id={id}
        role="dialog"
        aria-labelledby={heading}
        onToggle={(event) => {
          if (event.newState === "open")
            event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.hidePopover();
          trigger.current?.focus({ preventScroll: true });
        }}
      >
        <header>
          <strong id={heading}>{title}</strong>
          <button
            type="button"
            aria-label={messages.closeDetails}
            popoverTarget={id}
            popoverTargetAction="hide"
          >
            <ToolIcon name="close" />
          </button>
        </header>
        <div className="approval-detail-body" tabIndex={0}>
          {file ? <FileChangeDetails changes={approval.changes} /> : <pre>{text}</pre>}
        </div>
        {file && <small>{messages.fileScope}</small>}
      </div>
    </>
  );
}

export function ApprovalCard(props: ApprovalCardProps) {
  const { approval, editingDraft, onDecide } = props;
  if (approval.type === "commandApprovalRequested" && approval.computerApproval) {
    if (!isComputerApprovalRequest(approval.computerApproval)) return null;
    return (
      <ComputerApprovalCard
        key={approval.approvalKey}
        request={approval.computerApproval}
        reason={approval.reason}
        details={approval.command}
        editingDraft={editingDraft}
        onDecide={onDecide}
      />
    );
  }
  return <StandardApprovalCard {...props} />;
}

function StandardApprovalCard({ approval, onDecide, editingDraft = false }: ApprovalCardProps) {
  const heading = useId();
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const split = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const locked = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!menuOpen) return;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      if (event.target instanceof Node && !split.current?.contains(event.target))
        setMenuOpen(false);
    }
    document.addEventListener("click", dismiss, true);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("click", dismiss, true);
      document.removeEventListener("focusin", dismiss);
    };
  }, [menuOpen]);

  async function answer(decision: DecideCommandApproval["decision"]) {
    if (locked.current) return;
    locked.current = true;
    setMenuOpen(false);
    setSending(true);
    setError("");
    try {
      await onDecide(decision);
      // The parent retires this card on acknowledgment or a scoped close event.
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      locked.current = false;
      setSending(false);
    }
  }

  const command = approval.type === "commandApprovalRequested";
  const host = approval.type === "hostApproval";
  const external = host && approval.route?.kind === "a2a";
  const plugin = host && !!approval.route && !external;
  const similar = command && !!approval.similarCommandPrefix?.length;
  const session = plugin && approval.allowSession;
  const card = useRef<HTMLElement>(null);
  const accept = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (
      document.hasFocus() &&
      (active === document.body ||
        (active instanceof HTMLTextAreaElement &&
          active.closest(".chat-composer") &&
          !active.value))
    ) {
      if (editingDraft) card.current?.focus({ preventScroll: true });
      else accept.current?.focus({ preventScroll: true, focusVisible: false });
    }
  }, [editingDraft]);
  return (
    <section
      className="file-approval composer-input"
      data-shell-approval={command || undefined}
      ref={card}
      tabIndex={-1}
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.repeat && !event.nativeEvent.isComposing) {
          if (card.current?.querySelector(".approval-details:popover-open")) return;
          if (menuOpen) {
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
            trigger.current?.focus();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          void answer("decline");
        }
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
    >
      <header className="approval-header">
        <span className="approval-kind">
          <ToolIcon name={command ? "terminal" : "file"} />
          {external
            ? "A2A"
            : plugin
              ? messages.plugin
              : host
                ? messages.host
                : command
                  ? messages.terminal
                  : messages.fileChange}
        </span>
        <h4 id={heading} dir="auto">
          {host
            ? approval.title
            : command
              ? messages.allowCommand
              : approval.reason || messages.allowFile}
        </h4>
      </header>
      {command ? (
        <>
          {approval.reason && (
            <details
              className="approval-reason"
              onKeyDown={(event) => {
                if (
                  !event.currentTarget.open ||
                  event.key !== "Escape" ||
                  event.nativeEvent.isComposing
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.open = false;
              }}
            >
              <summary>{messages.reason}</summary>
              <p dir="auto">{approval.reason}</p>
            </details>
          )}
          <ApprovalCommand command={approval.command} />
        </>
      ) : (
        <ApprovalPreview approval={approval} />
      )}
      <div className="file-approval-actions">
        <button type="button" disabled={sending} onClick={() => void answer("decline")}>
          {messages.decline} <kbd aria-hidden="true">Esc</kbd>
        </button>
        <div className="approval-split" ref={split} data-open={menuOpen || undefined}>
          <button
            type="button"
            className="approval-accept"
            ref={accept}
            disabled={sending}
            onClick={() => void answer("accept")}
          >
            {plugin ? messages.allowPlugin : messages.allowOnce}{" "}
            <kbd aria-hidden="true">
              <ToolIcon name="return-key" />
            </kbd>
          </button>
          {(similar || session) && (
            <>
              <button
                className="approval-menu-trigger"
                ref={trigger}
                type="button"
                disabled={sending}
                aria-label={messages.chooseScope}
                aria-haspopup="menu"
                aria-controls={menuId}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    if (menuOpen) menu.current?.querySelector("button")?.focus();
                    else setMenuOpen(true);
                  }
                }}
              >
                <ChevronIcon direction="down" />
              </button>
              <div
                ref={menu}
                id={menuId}
                hidden={!menuOpen}
                className="approval-menu"
                role="menu"
                aria-label={messages.scope}
                onKeyDown={(event) => {
                  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                  const buttons = Array.from(
                    event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
                  );
                  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  const next =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? buttons.length - 1
                        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                          buttons.length;
                  event.preventDefault();
                  buttons[next]?.focus();
                }}
              >
                {similar && approval.similarCommandPrefix && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      disabled={sending}
                      aria-label={messages.allowSimilar}
                      aria-describedby={menuId + "-rule"}
                      onClick={() => void answer("allowSimilar")}
                    >
                      {messages.allowSimilar}
                    </button>
                    <code className="approval-rule-prefix" id={menuId + "-rule"}>
                      {approval.similarCommandPrefix
                        .map((arg) => (/^[a-zA-Z0-9_./:-]+$/.test(arg) ? arg : JSON.stringify(arg)))
                        .join(" ")}
                    </code>
                  </>
                )}
                {session && (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    disabled={sending}
                    onClick={() => void answer("acceptForSession")}
                  >
                    {messages.allowSession}
                  </button>
                )}
                {command && (
                  <small className="approval-menu-cwd" title={messages.cwd(approval.cwd)}>
                    <ToolIcon name="files" />
                    <span className="chat-sr-only">{messages.cwdPrefix}</span>
                    <bdi>{approval.cwd}</bdi>
                  </small>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {sending && <p role="status">{messages.submitting}</p>}
      {error && <Notification type="error">{messages.error(error)}</Notification>}
    </section>
  );
}
