import { ComposerInput } from "../composer/components/ComposerInput";
import { ComposerSendIcon } from "../composer/components/controls/ComposerSendIcon";
import { useComposerSubmitPreference } from "../settings/preferences/composerSubmitPreference";
import { fitsAgentText } from "../../../shared/conversation/agentText.ts";
import { Notification } from "@renderer/features/app/components/Notification";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import type { ContextReference } from "@shared/resources/contextReference";
import { ContextAttachment } from "./ContextAttachment";
import {
  allowsLocalPathSharing,
  type AgentScope,
  type AgentProfile,
} from "@shared/conversation/externalAgents";
import { agentTask } from "../../services/conversations/externalAgents";
import { AgentAvatar } from "../threads/components/activity/AgentAvatar";
import { externalAgentMessages } from "./locale";
import "./external.css";

const { delegate: messages, experimental, cancel } = externalAgentMessages;
type FormProps = {
  scope: AgentScope;
  profile: AgentProfile;
  initial: string;
  previousId?: string;
};
type Props = FormProps & { onClose: (sent: boolean) => void };
type InlineProps = Omit<FormProps, "initial" | "previousId"> & {
  previousId: string;
  label: string;
  disabled: boolean;
  onSent: (delegationId?: string) => void;
};

function destinationKey({ scope, profile, previousId }: FormProps) {
  return JSON.stringify([
    scope.workspacePath,
    scope.parentThreadId,
    profile.id,
    profile.address,
    previousId,
  ]);
}

export function DelegateDialog(props: Props) {
  return (
    <DelegationForm
      key={destinationKey(props)}
      {...props}
      onSent={() => props.onClose(true)}
      onCancel={() => props.onClose(false)}
    />
  );
}

export function InlineDelegationComposer(props: InlineProps) {
  const form = { ...props, initial: "" };
  return <DelegationForm key={destinationKey(form)} {...form} />;
}

function DelegationForm({
  scope,
  profile,
  initial,
  previousId,
  label,
  disabled = false,
  onSent,
  onCancel,
}: FormProps & {
  label?: string;
  disabled?: boolean;
  onSent: (delegationId?: string) => void;
  onCancel?: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, edit] = useState(initial);
  const [ticket, setTicket] = useState<string>();
  const [context, setContext] = useState<ContextReference>();
  const [preview, setPreview] = useState("");
  const incomplete = context !== undefined && !context.path.trim();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const inline = label !== undefined;
  const { mode: submitMode } = useComposerSubmitPreference();
  const locked = disabled || busy;
  useLayoutEffect(() => {
    if (ticket && !disabled && formRef.current?.contains(document.activeElement))
      field.current?.focus();
  }, [ticket, disabled]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (!ticket || busy) return;
    const timer = window.setTimeout(() => {
      setTicket(undefined);
      fail(messages.previewExpired);
    }, 55000);
    return () => window.clearTimeout(timer);
  }, [ticket, busy]);
  async function submit() {
    if (locked || inFlight.current || incomplete || !text.trim()) return;
    if (!ticket && !fitsAgentText(text)) {
      fail(messages.tooLarge);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    fail("");
    try {
      if (!ticket) {
        const reply = await agentTask({
          ...scope,
          action: "prepare",
          profileId: profile.id,
          text,
          previousId,
          ...(context && { context }),
        });
        if (!formRef.current && !dialogRef.current) return;
        if (!reply.ticket || (context && !reply.preview)) throw Error();
        setPreview(reply.preview ?? text);
        setTicket(reply.ticket);
      } else {
        const sent = await agentTask({ ...scope, action: "confirm", ticket });
        if (!formRef.current && !dialogRef.current) return;
        setTicket(undefined);
        if (sent.staleReference) {
          fail(messages.stale);
          return;
        }
        if (inline) {
          edit("");
          setPreview("");
        }
        onSent(sent.delegationId);
      }
    } catch {
      fail(
        ticket
          ? messages.sendUnconfirmed
          : context
            ? messages.referenceFailed
            : messages.previewFailed,
      );
      setTicket(undefined);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const expanded = (ticket ? preview : text).length > 2000;
  if (inline)
    return (
      <form
        className="chat-composer composer a2a-task-composer"
        aria-label={label}
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ComposerInput
          editorRef={field}
          editorLabel={label}
          readOnly={!!ticket || busy}
          disabled={disabled}
          actionsBlocked={locked || !!ticket}
          projectPaths={[]}
          draft={ticket ? preview : text}
          onEdit={(value) => {
            if (!ticket && !locked) {
              fail("");
              edit(value);
            }
          }}
          submitMode={submitMode}
          attachments={
            ticket && (
              <div className="a2a-delegation-target">
                {messages.previewText} · <bdi>{profile.address}</bdi>
              </div>
            )
          }
          leadingAction={
            ticket && (
              <button
                type="button"
                disabled={locked}
                title={messages.edit}
                aria-label={messages.edit}
                onClick={() => {
                  setTicket(undefined);
                  field.current?.focus();
                }}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M15 5l4 4M4 20l4-1L20 7a2.83 2.83 0 0 0-4-4L4 15z" />
                </svg>
              </button>
            )
          }
        >
          <span className="a2a-recipient">
            <bdi>{profile.name}</bdi>
          </span>
          <button
            key={ticket ? "confirm" : "preview"}
            type="submit"
            className="composer-action is-send"
            title={ticket ? messages.confirmSend : messages.previewTask}
            disabled={locked || !text.trim()}
          >
            <span className="chat-sr-only">
              {ticket ? messages.confirmSend : messages.previewTask}
            </span>
            {busy ? (
              <span className="composer-action-spinner" aria-hidden="true" />
            ) : ticket ? (
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m5 12 5 5 9-10" />
              </svg>
            ) : (
              <ComposerSendIcon />
            )}
          </button>
        </ComposerInput>
        {error && <Notification type="error">{error}</Notification>}
      </form>
    );
  return (
    <dialog
      className="ext-agents ext-dialog"
      aria-label={messages.title}
      data-expanded={expanded}
      ref={dialogRef}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!inFlight.current) onCancel?.();
      }}
    >
      <div className="ext-row">
        <AgentAvatar id={profile.id} />
        <strong>
          <bdi>{profile.name}</bdi>
        </strong>
        <span className="ext-badge">{experimental}</span>
      </div>
      <bdi className="a2a-delegation-target">{profile.address}</bdi>
      <label>
        {ticket ? messages.previewText : (label ?? messages.taskContent)}
        <textarea
          ref={field}
          aria-label={label ?? messages.taskContent}
          spellCheck={false}
          readOnly={!!ticket || busy}
          disabled={disabled}
          value={ticket ? preview : text}
          onChange={(event) => {
            fail("");
            edit(event.target.value);
          }}
          placeholder={messages.taskPlaceholder}
        />
      </label>
      {!previousId && allowsLocalPathSharing(profile.address) && (
        <div hidden={!!ticket}>
          <ContextAttachment
            workspacePath={scope.workspacePath}
            value={context}
            disabled={locked || !!ticket}
            onChange={(value) => {
              fail("");
              setContext(value);
            }}
          />
        </div>
      )}
      {error && <Notification type="error">{error}</Notification>}
      <footer>
        {(ticket || onCancel) && (
          <button
            type="button"
            disabled={locked}
            onClick={() => (ticket ? setTicket(undefined) : onCancel?.())}
          >
            {ticket ? messages.edit : cancel}
          </button>
        )}
        <button
          type="button"
          className="ext-primary"
          disabled={locked || !text.trim() || incomplete}
          onClick={() => void submit()}
        >
          {ticket ? messages.confirmSend : messages.previewTask}
        </button>
      </footer>
    </dialog>
  );
}
