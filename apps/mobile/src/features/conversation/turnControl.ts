import type { Binding } from "@codexbun/mobile-protocol/pairing";
import type { TimelineLine as Line, Progress, TurnControl } from "@codexbun/mobile-protocol/chats";
import { request } from "../../infrastructure/relay/request";
import { clearDraft, submittedPrompt, type ThreadDrafts } from "../composer/threadDrafts";
import { projectsMessages } from "../../shared/messages/projects";
import type { RefObject } from "react";
type Session = ReturnType<ThreadDrafts["thread"]>;
export function createTurnControl({
  session,
  op,
  controlMode,
  active,
  accessLost,
  b,
  id,
  lines,
  mounted,
  say,
}: {
  session: Session;
  op: string;
  controlMode: Progress["controlMode"];
  active: boolean;
  accessLost: boolean;
  b: Binding;
  id: string;
  lines: Line[];
  mounted: RefObject<boolean>;
  say: (text: string) => void;
}) {
  return async function control(action: "interrupt" | "steer") {
    const state = session.get();
    if (
      !op ||
      state.send?.op !== op ||
      state.send.phase !== "pending" ||
      !controlMode ||
      !active ||
      accessLost ||
      state.control?.busy
    )
      return;
    const snapshot = state.draft;
    if (
      action === "steer" &&
      (!snapshot.text.trim() || snapshot.references.length || snapshot.attachments.length)
    )
      return;
    const previous = state.control;
    const reuse =
      previous?.op === op &&
      previous.command.action === action &&
      (previous.command.action === "interrupt" || previous.command.text === snapshot.text);
    const key = `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-ctl`;
    const command: TurnControl = reuse
      ? previous.command
      : action === "interrupt"
        ? { id: key, action, mode: controlMode }
        : { id: key, action, mode: controlMode, text: snapshot.text };
    session.update((state) => ({ ...state, control: { op, command, busy: true } }));
    try {
      const result = await request<{ accepted: boolean }>(
        b,
        `/v1/threads/${id}/operations/${op}`,
        command,
      );
      if (session.get().control?.command !== command) return;
      if (result?.accepted !== true) throw Error();
      session.update((state) => ({
        ...state,
        draft: action === "steer" ? clearDraft(state.draft, snapshot.revision) : state.draft,
        prompts:
          command.action === "steer" && !state.prompts.some((row) => row.op === command.id)
            ? [
                ...state.prompts,
                submittedPrompt({ op: command.id, text: command.text, followUp: true }, lines),
              ]
            : state.prompts,
        control: undefined,
      }));
      if (mounted.current)
        say(action === "steer" ? projectsMessages.steerDelivered : projectsMessages.stopRequested);
    } catch {
      if (session.get().control?.command !== command) return;
      session.update((state) => ({ ...state, control: { op, command, busy: false } }));
      if (mounted.current) say(projectsMessages.actionUnconfirmed);
    }
  };
}
