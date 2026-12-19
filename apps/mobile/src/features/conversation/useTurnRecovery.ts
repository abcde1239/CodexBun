import type { Binding } from "@codexbun/mobile-protocol/pairing";
import type { Progress } from "@codexbun/mobile-protocol/chats";
import { messageReceipt } from "../../infrastructure/storage/creationIntent";
import { request, RequestError } from "../../infrastructure/relay/request";
import type { ChatCache } from "../../infrastructure/storage/chatCache";
import { followReply } from "../transcript/followReply";
import { restoreDraft, type ThreadDrafts } from "../composer/threadDrafts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { isProgress } from "@codexbun/mobile-protocol/chats";
import { projectsMessages } from "../../shared/messages/projects";
import type { RefObject } from "react";
type Session = ReturnType<ThreadDrafts["thread"]>;
export function useTurnRecovery({
  session,
  active,
  visible,
  connected,
  canReadProjects,
  accessLost,
  setAccessLost,
  id,
  projectId,
  b,
  cache,
  invalidate,
  invalidateCatalog,
  mounted,
  setEditing,
}: {
  session: Session;
  active: boolean;
  visible: boolean;
  connected: boolean;
  canReadProjects: boolean;
  accessLost: boolean;
  setAccessLost: (value: boolean) => void;
  id: string;
  projectId: string;
  b: Binding;
  cache: ChatCache;
  invalidate: () => void;
  invalidateCatalog: () => void;
  mounted: RefObject<boolean>;
  setEditing: (
    value: NonNullable<NonNullable<ReturnType<Session["get"]>["send"]>["replacement"]> | null,
  ) => void;
}) {
  const attempt = session.get().send;
  const op = attempt?.op;
  const receipt = useMemo(() => messageReceipt(id, b), [id, b]);
  const [trackingIssue, setTrackingIssue] = useState(""),
    [ready, setReady] = useState(false),
    [receiptError, setReceiptError] = useState(false);
  const [watchAttempt, retryWatch] = useState(0);
  const [resolvingReceipt, setResolvingReceipt] = useState(false);
  const canResolveReceipt = active && visible && connected && canReadProjects && !accessLost;
  const receiptAccess = useRef(canResolveReceipt);
  receiptAccess.current = canResolveReceipt;
  const [showCompleted, setShowCompleted] = useState(false);
  useEffect(() => {
    if (!showCompleted) return;
    const timer = setTimeout(() => setShowCompleted(false), 4000);
    return () => clearTimeout(timer);
  }, [showCompleted]);
  const previousProgress = useRef<Progress["status"] | undefined>(undefined);
  const [receiptReadAttempt, retryReceiptRead] = useState(0);
  useEffect(() => {
    if (!active || !visible || ready) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    if (session.get().send || session.get().retryUnsent) {
      setReady(true);
      return;
    }
    setReceiptError(false);
    receipt
      .read()
      .then((v) => {
        if (live) {
          if (v)
            session.update((state) =>
              state.send
                ? state
                : {
                    ...state,
                    send: { op: v, phase: "unknown" },
                  },
            );
          setReceiptError(false);
          setReady(true);
        }
      })
      .catch(() => {
        if (!live) return;
        setReceiptError(true);
        retry = setTimeout(
          () => retryReceiptRead((n) => n + 1),
          Math.min(30000, 2000 * 2 ** receiptReadAttempt),
        );
      });
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [active, visible, ready, receipt, session, receiptReadAttempt]);
  const releaseReceipt = useCallback(
    async (key: string, reusable: boolean) => {
      try {
        const current = await receipt.confirm(key);
        session.update((state) =>
          state.send?.op !== key
            ? state
            : {
                ...state,
                send: current ? { op: current, phase: "unknown" } : undefined,
                retryUnsent: undefined,
                receiptReleaseFailed: false,
              },
        );
      } catch {
        session.update((state) =>
          state.send?.op !== key
            ? state
            : {
                ...state,
                ...(reusable
                  ? { send: undefined, retryUnsent: key }
                  : { receiptReleaseFailed: true }),
              },
        );
      }
    },
    [receipt, session],
  );

  const receive = useCallback(
    (key: string, value: Progress, fromPost = false) => {
      const state = session.get();
      const current = state.send;
      if (current?.op !== key || current.phase === "final") return;
      const permissionChanged = value.failureReason === "permission-changed";
      const notSent =
        value.status === "failed" && (permissionChanged || value.submissionRejected === true);
      // A watch can see the reservation while the host is still checking permission.
      const started = !!(
        current.started ||
        value.turnAccepted === true ||
        value.controlMode ||
        value.reply ||
        value.timeline?.length ||
        value.commands?.length ||
        value.status === "completed" ||
        value.status === "interrupted"
      );
      const accepted =
        !notSent && !!(current.accepted || started || (fromPost && value.status === "pending"));
      const phase =
        value.status === "unknown" || (value.status === "pending" && !accepted)
          ? "unknown"
          : value.status === "pending"
            ? "pending"
            : "final";
      const inconclusiveFailure = !notSent && value.status === "failed" && !started;
      const prompt = current.prompt;
      if (mounted.current) {
        setTrackingIssue("");
        if (value.status === "completed" && previousProgress.current !== "completed")
          setShowCompleted(true);
        previousProgress.current = value.status;
        if (notSent && current.replacement) setEditing(current.replacement);
      }
      session.update((state) => {
        const draft = notSent ? restoreDraft(state.draft, current) : state.draft;
        const newerDraft =
          current.draft && current.draft.revision !== state.draft.revision && draft === state.draft;
        const prompts = notSent
          ? state.prompts.filter((row) => row.op !== key)
          : (accepted || inconclusiveFailure) && !current.accepted && prompt
            ? [...state.prompts, prompt]
            : state.prompts;
        return {
          ...state,
          draft,
          control: phase === "final" ? undefined : state.control,
          restoreSelection: notSent && draft !== state.draft ? draft.selection : undefined,
          prompts,
          send: {
            ...current,
            accepted,
            started,
            phase,
            unresolvedReceipt: value.status === "unknown",
          },
          sendIssue: notSent
            ? newerDraft
              ? projectsMessages.previousMessageNotSent
              : permissionChanged
                ? projectsMessages.checkThreadPermission
                : projectsMessages.desktopRejectedMessage
            : undefined,
          terminalIssue: inconclusiveFailure ? projectsMessages.replyStartUnconfirmed : undefined,
          failedReplacement:
            !notSent && value.status === "failed" ? current.replacement?.text : undefined,
          progress:
            notSent || inconclusiveFailure
              ? null
              : phase === "unknown"
                ? state.progress
                : (value.status === "failed" || value.status === "interrupted") &&
                    !value.reply &&
                    !value.timeline?.length &&
                    state.progress?.status === "pending"
                  ? {
                      ...value,
                      reply: state.progress.reply,
                      timeline: state.progress.timeline,
                      commands: value.commands ?? state.progress.commands,
                    }
                  : value,
          syncRevision:
            state.syncRevision +
            (phase === "final" || (value.status === "unknown" && !current.unresolvedReceipt)
              ? 1
              : 0),
        };
      });
      if (notSent && !permissionChanged) invalidateCatalog();
      if (phase === "final") void releaseReceipt(key, false);
    },
    [invalidateCatalog, releaseReceipt, session],
  );

  const readReceipt = useCallback(
    async (key: string) => {
      const value = await request<Progress>(b, `/v1/threads/${id}/operations/${key}`);
      if (!isProgress(value)) throw new Error("Invalid send receipt");
      return value;
    },
    [b, id],
  );
  const watching = attempt?.phase === "pending" || attempt?.phase === "unknown";
  const checkReply =
    canReadProjects &&
    !accessLost &&
    (attempt?.phase === "unknown" || (watching && !!trackingIssue));
  useEffect(() => {
    if (!op || !watching || !active || !canReadProjects || accessLost || resolvingReceipt) return;
    let live = true;
    const stop = followReply(
      b,
      id,
      op,
      undefined,
      (value) => {
        if (live) receive(op, value);
      },
      setTrackingIssue,
      undefined,
      async () => {
        try {
          await cache.readThread(projectId, id, 0, false);
        } catch (error) {
          if (live && error instanceof RequestError && [401, 403, 404].includes(error.status))
            invalidate();
          throw error;
        }
      },
      async () => {
        try {
          return await readReceipt(op);
        } catch (error) {
          if (live && error instanceof RequestError && [401, 403].includes(error.status)) {
            setAccessLost(true);
            invalidate();
          }
          throw error;
        }
      },
    );
    return () => {
      live = false;
      stop();
    };
  }, [
    active,
    accessLost,
    canReadProjects,
    connected,
    b,
    cache,
    projectId,
    id,
    op,
    watching,
    receive,
    readReceipt,
    invalidate,
    watchAttempt,
    resolvingReceipt,
  ]);

  function askToFinishTracking(key: string) {
    const canFinish = () => {
      const send = session.get().send;
      return mounted.current && receiptAccess.current && send?.op === key && send.unresolvedReceipt;
    };
    if (!canFinish() || resolvingReceipt) return;
    Alert.alert(projectsMessages.stopTrackingTitle, projectsMessages.stopTrackingExplanation, [
      { text: projectsMessages.cancel, style: "cancel" },
      { text: projectsMessages.stopTrackingAndContinue, onPress: () => void finish() },
    ]);

    async function finish() {
      if (!canFinish()) return;
      setResolvingReceipt(true);
      setTrackingIssue("");
      let deleting = false;
      try {
        await cache.readThread(projectId, id, 0, true);
        if (!canFinish()) return;
        const value = await readReceipt(key);
        if (!canFinish()) return;
        if (value.status !== "unknown") {
          receive(key, value);
          if (value.status === "pending") retryWatch((n) => n + 1);
          return;
        }
        deleting = true;
        const current = await receipt.confirm(key);
        session.update((state) => {
          const send = state.send;
          if (send?.op !== key || !send.unresolvedReceipt) return state;
          if (current) return { ...state, send: { op: current, phase: "unknown" } };
          const draft = send.started ? state.draft : restoreDraft(state.draft, send);
          return {
            ...state,
            draft,
            restoreSelection: draft === state.draft ? undefined : draft.selection,
            send: undefined,
            prompts: state.prompts.filter((prompt) => prompt.op !== key),
            progress: null,
            failedReplacement: send.replacement?.text,
            syncRevision: state.syncRevision + 1,
          };
        });
      } catch (error) {
        if (!canFinish()) return;
        if (error instanceof RequestError && [401, 403, 404].includes(error.status)) {
          session.update((state) =>
            state.send?.op === key
              ? { ...state, send: { ...state.send, unresolvedReceipt: false } }
              : state,
          );
          setAccessLost(true);
          invalidate();
        } else {
          setTrackingIssue(
            deleting
              ? projectsMessages.receiptClearFailed
              : projectsMessages.receiptVerificationFailed,
          );
        }
      } finally {
        if (mounted.current) setResolvingReceipt(false);
      }
    }
  }

  function resetStatus() {
    setTrackingIssue("");
    setShowCompleted(false);
    previousProgress.current = undefined;
  }
  return {
    ready,
    receiptError,
    trackingIssue,
    showCompleted,
    resetStatus,
    retryReceiptRead,
    canResolveReceipt,
    watching,
    checkReply,
    resolvingReceipt,
    retryWatch,
    askToFinishTracking,
    releaseReceipt,
    receive,
    receipt,
  };
}
