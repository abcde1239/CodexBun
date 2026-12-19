import { computerReference, computerPrompt } from "../composer/composerEdit";
import { attachmentByteLength, attachmentDataUrl } from "../../shared/attachments/attachmentData";
import { optimisticResourcePrompt } from "../resources/resourceCatalog";
import { isChatSubmission } from "@codexbun/mobile-protocol/chats";
import type { ChatOptions, TimelineLine, PermissionMode } from "@codexbun/mobile-protocol/chats";
import type { RefObject } from "react";
import type { ChatCache } from "../../infrastructure/storage/chatCache";
import type { PermissionPreference } from "../../infrastructure/storage/startupSnapshot";
import {
  clearDraft,
  submittedPrompt,
  restoreDraft,
  type ThreadDrafts,
} from "../composer/threadDrafts";
import { projectsMessages } from "../../shared/messages/projects";
import type { useTurnRecovery } from "./useTurnRecovery";
type Session = ReturnType<ThreadDrafts["thread"]>;
type Replacement = NonNullable<NonNullable<ReturnType<Session["get"]>["send"]>["replacement"]>;
export function createSubmission({
  session,
  options,
  permissionMode,
  preference,
  sessionPermission,
  active,
  ready,
  waitingForPermission,
  accessLost,
  cache,
  id,
  attachmentsAvailable,
  lines,
  resetStatus,
  say,
  receipt,
  mounted,
  resumeFollowing,
  invalidateCatalog,
  releaseReceipt,
  setEditing,
  receive,
}: Pick<
  ReturnType<typeof useTurnRecovery>,
  "resetStatus" | "receipt" | "releaseReceipt" | "receive"
> & {
  session: Session;
  options: ChatOptions;
  permissionMode: PermissionMode;
  preference?: PermissionPreference;
  sessionPermission?: PermissionMode;
  active: boolean;
  ready: boolean;
  waitingForPermission: boolean;
  accessLost: boolean;
  cache: ChatCache;
  id: string;
  attachmentsAvailable: boolean;
  lines: TimelineLine[];
  say: (text: string) => void;
  mounted: RefObject<boolean>;
  resumeFollowing: () => void;
  invalidateCatalog: () => void;
  setEditing: (value: Replacement | null) => void;
}) {
  return async function send(replacement?: Replacement) {
    const state = session.get();
    const snapshot = state.draft;
    const files = replacement ? [] : snapshot.attachments;
    const computerUse =
      !replacement && snapshot.references.some((ref) => ref.handle === computerReference.handle);
    const rawText = replacement
      ? replacement.text
      : computerPrompt(snapshot.text, snapshot.references);
    const text = rawText.trim() ? rawText : "";
    if (
      !active ||
      !ready ||
      waitingForPermission ||
      accessLost ||
      state.send ||
      state.control?.busy ||
      cache.pendingSend(id) ||
      !isChatSubmission(text, { attachments: files }) ||
      (!!files.length && !attachmentsAvailable) ||
      (replacement?.original === text && !replacement?.references?.length)
    )
      return;

    const key =
      state.retryUnsent ??
      `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-msg`;
    const refs = replacement
      ? (replacement.references ?? [])
      : computerUse
        ? []
        : snapshot.references;
    const inline = !!refs.length && refs.every((ref) => ref.draftOffset !== undefined);
    const sendOptions: ChatOptions = {
      ...options,
      permissionMode,
      ...(preference === "follow" &&
        permissionMode === sessionPermission && { followSessionPermission: true }),
      ...(replacement && { editKey: replacement.key }),
      ...(computerUse && { computerUse: true }),
      ...(refs.length > 0 && { resourceHandles: refs.map((ref) => ref.handle) }),
      ...(inline && { resourceOffsets: refs.map((ref) => ref.draftOffset!) }),
      ...(files.length && { attachments: files }),
    };
    const display = optimisticResourcePrompt(text, refs, inline);
    session.update((state) => ({
      ...state,
      send: {
        op: key,
        phase: "posting",
        draft: replacement ? undefined : snapshot,
        prompt: replacement
          ? undefined
          : submittedPrompt(
              {
                op: key,
                text: display.text,
                resourceLabels: display.labels,
                ...(files.length && {
                  attachments: files.map(({ name, mimeType, base64 }) => ({
                    name,
                    mimeType,
                    bytes: attachmentByteLength(base64),
                  })),
                  attachmentImages: files.map(attachmentDataUrl),
                }),
              },
              lines,
            ),
        replacement,
      },
      retryUnsent: undefined,
      sendIssue: undefined,
      receiptReleaseFailed: false,
      restoreSelection: undefined,
      terminalIssue: undefined,
      failedReplacement: undefined,
      progress: null,
    }));
    resetStatus();
    say("");

    const result = await cache.submit(
      id,
      key,
      text,
      sendOptions,
      () => receipt.save(key),
      () => {
        if (mounted.current) resumeFollowing();
        session.update((state) => {
          if (state.send?.op !== key) return state;
          const draft = clearDraft(state.draft, state.send.draft?.revision);
          return {
            ...state,
            draft,
            send: {
              ...state.send,
              phase: "dispatching",
              clearedDraftRevision: draft !== state.draft ? draft.revision : undefined,
            },
          };
        });
      },
    );
    if (result.kind === "not-sent") {
      session.update((state) => {
        if (state.send?.op !== key) return state;
        const draft = restoreDraft(state.draft, state.send);
        return {
          ...state,
          draft,
          restoreSelection: draft !== state.draft ? draft.selection : undefined,
          send: { ...state.send, phase: "final" },
          sendIssue:
            result.reason === "permission"
              ? projectsMessages.sendPermissionDenied
              : result.reason === "route"
                ? projectsMessages.checkThreadSharing
                : result.reason === "validation"
                  ? projectsMessages.checkMessageAndSettings
                  : projectsMessages.messageNotSent,
          syncRevision: state.syncRevision + (result.reason === "route" ? 1 : 0),
        };
      });
      if (result.reason === "permission" || (result.reason === "validation" && files.length))
        invalidateCatalog();
      await releaseReceipt(key, true);
      return;
    }
    if (session.get().send?.op !== key) return;
    if (mounted.current) {
      if (replacement) setEditing(null);
    }
    if (result.kind === "received") {
      if (result.progress.status !== "failed" && (options.model || options.effort))
        cache.markSelectionSubmitted(options);
      receive(key, result.progress, true);
    } else session.update((state) => ({ ...state, send: { ...state.send!, phase: "unknown" } }));
  };
}
