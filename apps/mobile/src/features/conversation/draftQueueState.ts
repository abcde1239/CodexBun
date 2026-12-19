import { clearDraft, type ThreadState } from "../composer/threadDrafts";

// Never dispatch from a timer or a reconnect. A queued draft must be restored and
// submitted explicitly, using current device permissions and a fresh operation.
export function hasDraft({ draft }: ThreadState) {
  return !!(draft.text.trim() || draft.attachments.length || draft.references.length);
}
export function enqueueDraft(state: ThreadState): ThreadState {
  const queued = state.queued ?? [];
  if (!hasDraft(state) || queued.length >= 3 || state.control?.busy) return state;
  return {
    ...state,
    queued: [...queued, state.draft],
    draft: clearDraft(state.draft, state.draft.revision),
    restoreSelection: undefined,
  };
}
export function takeDraft(state: ThreadState, discard = false): ThreadState {
  const [first, ...queued] = state.queued ?? [];
  if (!first || (!discard && hasDraft(state))) return state;
  if (discard) return { ...state, queued };
  return {
    ...state,
    queued,
    draft: { ...first, revision: state.draft.revision + 1 },
    restoreSelection: first.selection,
  };
}
