import { Notification } from "@renderer/features/app/components/Notification";
import { useState, useRef, useEffect } from "react";
import type { AgentScope, AgentProfile } from "@shared/conversation/externalAgents";
import { agentTask } from "../../services/conversations/externalAgents";
import { AgentAvatar } from "../threads/components/activity/AgentAvatar";
import { externalAgentMessages } from "./locale";
import "./external.css";

const { delegate: messages, experimental, cancel } = externalAgentMessages;
const reviewPrefix =
  "Review only the excerpt below. Report concrete issues with supporting evidence. Do not use tools or change files.\n\n";
export function DelegateDialog({
  scope,
  profile,
  initial,
  previousId,
  onClose,
}: {
  scope: AgentScope;
  profile: AgentProfile;
  initial: string;
  previousId?: string;
  onClose: (sent: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, edit] = useState(initial);
  const [ticket, setTicket] = useState<string>();
  const [review, setReview] = useState(false);
  const outgoing = review ? reviewPrefix + text : text;
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (!ticket) return;
    const timer = window.setTimeout(() => {
      setTicket(undefined);
      fail(messages.previewExpired);
    }, 55000);
    return () => window.clearTimeout(timer);
  }, [ticket]);
  async function submit() {
    if (busy) return;
    setBusy(true);
    fail("");
    try {
      if (!ticket) {
        const reply = await agentTask({
          ...scope,
          action: "prepare",
          profileId: profile.id,
          text: outgoing,
          previousId,
        });
        if (!reply.ticket) throw Error();
        setTicket(reply.ticket);
      } else {
        await agentTask({ ...scope, action: "confirm", ticket });
        onClose(true);
      }
    } catch {
      fail(ticket ? messages.sendUnconfirmed : messages.previewFailed);
      setTicket(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="ext-agents ext-dialog"
      ref={ref}
      aria-label={messages.title}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose(false);
      }}
    >
      <div className="ext-row">
        <AgentAvatar id={profile.id} />
        <strong>
          <bdi>{profile.name}</bdi>
        </strong>
        <span className="ext-badge">{experimental}</span>
      </div>
      <bdi>{profile.address}</bdi>
      {!ticket && !previousId && (
        <div role="group" className="ext-mode" aria-label={messages.taskType}>
          {(["delegateTask", "independentReview"] as const).map((mode, i) => (
            <button
              type="button"
              key={mode}
              disabled={busy}
              aria-pressed={review === Boolean(i)}
              onClick={() => setReview(Boolean(i))}
            >
              {messages[mode]}
            </button>
          ))}
        </div>
      )}
      <label>
        {ticket ? messages.previewText : review ? messages.reviewExcerpt : messages.taskContent}
        <textarea
          aria-label={messages.taskContent}
          maxLength={review ? 16384 - reviewPrefix.length : 16384}
          readOnly={!!ticket || busy}
          value={ticket ? outgoing : text}
          onChange={(e) => edit(e.target.value)}
          placeholder={messages.taskPlaceholder}
        />
      </label>
      {error && <Notification type="error">{error}</Notification>}
      <footer>
        <button disabled={busy} onClick={() => (ticket ? setTicket(undefined) : onClose(false))}>
          {ticket ? messages.edit : cancel}
        </button>
        <button
          className="ext-primary"
          disabled={busy || !text.trim() || outgoing.length > 16384}
          onClick={() => void submit()}
        >
          {ticket ? messages.confirmSend : messages.previewTask}
        </button>
      </footer>
    </dialog>
  );
}
