import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { chatReducer, initialChatState } from "../state/chatState";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import type { RouteHistory } from "@shared/workspace/workspace";
import { MAX_RESOURCE_REFERENCES } from "@renderer/features/composer/components/resources/resourceDraftTypes";
export type SavedChatDraft = { text: string; resourceReferences?: ComposerResourceReference[] };
export type ChatDraftHandoff = {
  id: number | symbol;
  text: string;
  reference?: ComposerResourceReference;
  onApplied?: (attached: boolean) => void;
};

export type ThreadDraftOwner = {
  key: string;
  threadId?: string;
  drafts: Map<string, SavedChatDraft>;
};
type RouteDraftOptions = {
  submittingRevision?: number;
  threadDraft?: ThreadDraftOwner;
  workspacePath: string;
  projectPickerDraft?: string;
  draftHandoff?: ChatDraftHandoff;
  interruptedBlankDrafts?: Map<string, string>;
  projectHome: boolean | null;
  navigationPending: boolean;
  registeredProject: boolean;
  routeHistory?: RouteHistory | null;
};
export function useChatRouteState({
  submittingRevision,
  threadDraft,
  workspacePath,
  projectPickerDraft,
  draftHandoff,
  interruptedBlankDrafts,
  projectHome,
  navigationPending,
  registeredProject,
  routeHistory,
}: RouteDraftOptions) {
  const draftKey = threadDraft?.key;
  const drafts = threadDraft?.drafts;
  const [state, dispatch] = useReducer(chatReducer, workspacePath, (path) => ({
    ...initialChatState(path),
    resourceReferences: draftKey ? drafts?.get(draftKey)?.resourceReferences : undefined,
    draft: draftKey ? (drafts?.get(draftKey)?.text ?? "") : (projectPickerDraft ?? ""),
  }));
  const [previousHistory, setPreviousHistory] = useState<RouteHistory | null>();
  if (routeHistory !== previousHistory) {
    setPreviousHistory(routeHistory);
    if (routeHistory) dispatch({ type: "routeHistory", value: routeHistory });
    else if (routeHistory === null) dispatch({ type: "invalidateRouteHistory" });
  }
  // A submission snapshot is for recovery only. All draft consumers, including
  // route caches and plugin handoffs, must see the same text as the editor.
  const last = state.turns.at(-1);
  const draftStaged =
    (last?.status === "pending" && last.retainedDraftRevision === state.draftRevision) ||
    submittingRevision === state.draftRevision;
  const visibleDraft = draftStaged ? "" : state.draft;
  const visibleReferences = draftStaged ? undefined : state.resourceReferences;
  const previousDraftKey = useRef(draftKey);
  useLayoutEffect(() => {
    const previous = previousDraftKey.current;
    previousDraftKey.current = draftKey;
    if (previous !== draftKey) {
      // Selection can become known without a remount, e.g. after the first turn.
      const editedBeforeBinding = previous === undefined && state.draftRevision > 0;
      const saved = draftKey ? drafts?.get(draftKey) : undefined;
      // Text typed before the catalog identifies this thread must not erase its saved draft.
      const text =
        editedBeforeBinding && saved && visibleDraft
          ? [saved.text, visibleDraft].filter(Boolean).join("\n")
          : (saved?.text ?? (previous === undefined ? visibleDraft : ""));
      const resourceReferences =
        saved?.resourceReferences ??
        (!saved && previous === undefined ? visibleReferences : undefined);
      if (text !== visibleDraft || resourceReferences !== visibleReferences) {
        dispatch({ type: "restoreDraft", text, resourceReferences });
        return;
      }
    }
    if (!draftKey || !drafts) return;
    // Preserve text and the exact selected handles as one draft; never rebuild references by name.
    if (visibleDraft || visibleReferences?.length)
      drafts.set(draftKey, { text: visibleDraft, resourceReferences: visibleReferences });
    else drafts.delete(draftKey);
  }, [draftKey, drafts, visibleDraft, visibleReferences, state.draftRevision]);
  const consumedHandoff = useRef<ChatDraftHandoff["id"]>(undefined);
  useLayoutEffect(() => {
    if (!draftHandoff || consumedHandoff.current === draftHandoff.id) return;
    consumedHandoff.current = draftHandoff.id;
    if (!draftHandoff.text) return;
    const text = [visibleDraft, draftHandoff.text].filter(Boolean).join("\n");
    const reference = draftHandoff.reference;
    const references = visibleReferences ?? [];
    const alreadyAttached = references.some(({ handle }) => handle === reference?.handle);
    const canAttach = Boolean(reference && references.length < MAX_RESOURCE_REFERENCES);
    if (reference && !alreadyAttached && canAttach) {
      dispatch({
        type: "restoreDraft",
        text,
        resourceReferences: [
          ...references,
          visibleDraft ? { ...reference, draftOffset: visibleDraft.length + 1 } : reference,
        ],
      });
    } else {
      dispatch({ type: "edit", text });
    }
    draftHandoff.onApplied?.(alreadyAttached || canAttach);
  }, [draftHandoff, visibleDraft, visibleReferences]);
  useLayoutEffect(() => {
    if (draftKey || !projectHome || navigationPending || !interruptedBlankDrafts) return;
    const saved = interruptedBlankDrafts.get(workspacePath);
    interruptedBlankDrafts.delete(workspacePath);
    if (saved && !state.draftRevision && !state.draft) dispatch({ type: "edit", text: saved });
  }, [
    draftKey,
    interruptedBlankDrafts,
    navigationPending,
    projectHome,
    workspacePath,
    state.draft,
    state.draftRevision,
  ]);
  function editDraft(text: string) {
    if (registeredProject && !draftKey && navigationPending)
      interruptedBlankDrafts?.set(workspacePath, text);
    dispatch({ type: "edit", text });
  }
  return { state, dispatch, editDraft, draftStaged, visibleDraft, visibleReferences };
}
