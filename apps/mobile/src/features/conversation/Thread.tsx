import { DraftQueue } from "./DraftQueue";
import { createSubmission } from "./submission";
import { computerPrompt } from "../composer/composerEdit";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import type {
  ChatProject,
  TimelineLine as Line,
  ChatCatalog,
  MobileChatAttachment,
  MobileFileLink,
  MobileFilePreview,
  ResourceBrowseRequest,
} from "@codexbun/mobile-protocol/chats";
import { MotionModal } from "../../shared/ui/MotionPreferences";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import {
  effectivePermission,
  type PermissionPreference,
} from "../../infrastructure/storage/startupSnapshot";
import { request } from "../../infrastructure/relay/request";
import type { ChatCache } from "../../infrastructure/storage/chatCache";
import { TranscriptRows, type MobileTranscriptLine } from "../transcript/TranscriptRows";
import { parseResourceBrowse } from "../resources/resourceCatalog";
import { ResourcePreview } from "../resources/ResourcePreview";
import { LinkedFilePreview } from "../resources/LinkedFilePreview";
import { ThreadOptions } from "./ThreadControls";
import { ThreadStatusSheet, useThreadStatus } from "./ThreadStatus";
import { PendingApprovals } from "../approvals/PendingApprovals";
import { PendingQuestion } from "../questions/PendingQuestion";
import { useThreadQuestions } from "../questions/useThreadQuestions";
import { Action, ControlPressable, Header, IconButton, usePalette } from "../../shared/ui/Controls";
import { DirectoryList, type DirectoryReadStatus } from "../directory/DirectoryList";
import { Composer, type ComposerAttachmentAccess } from "../composer/Composer";
import { ResourceDirectory, type DraftReference } from "../resources/ResourceMention";
import { ResponseStatus } from "./ResponseStatus";
import { ReturnToLatest, useTranscriptScroll } from "../transcript/TranscriptScroll";
import { outstandingPrompts, type ThreadDrafts } from "../composer/threadDrafts";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Keyboard, KeyboardAvoidingView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { projectsMessages } from "../../shared/messages/projects";
import { createTurnControl } from "./turnControl";
import { navigationStyles } from "./navigationStyles";
import { ReceiptStatusRow } from "./ReceiptStatusRow";
import { useTurnRecovery } from "./useTurnRecovery";
import { useHistorySync } from "./useHistorySync";
import { useRefresh } from "./useRefresh";
export function Thread({
  grants,
  canReadProjects,
  preference,
  permissionPending,
  permissionError,
  choosePermission,
  canApprove,
  visible,
  directory,
  showDirectory,
  cache,
  drafts,
  catalog,
  attachmentAccess,
  catalogError,
  retryCatalog,
  invalidateCatalog,
  id,
  b,
  active,
  connected,
  title,
  projectName,
  projectId,
  back,
  settings,
  siblings,
  directoryLoading,
  directoryReadStatus,
  retryDirectory,
  recentlyCreated,
  selectThread,
  allProjects,
  follow,
  responseNotifications,
}: {
  canReadProjects: boolean;
  grants?: Pick<ChatCatalog, "allowFull" | "otherModes">;
  preference?: PermissionPreference;
  permissionPending: boolean;
  permissionError: string;
  choosePermission: (next: PermissionPreference) => void;
  canApprove: boolean;
  visible: boolean;
  directory: boolean;
  showDirectory: (open: boolean) => void;
  cache: ChatCache;
  drafts: ThreadDrafts;
  catalog?: ChatCatalog;
  attachmentAccess: ComposerAttachmentAccess;
  catalogError: string;
  retryCatalog: () => void;
  invalidateCatalog: () => void;
  id: string;
  b: Binding;
  active: boolean;
  connected: boolean;
  title?: string;
  projectName: string;
  projectId: string;
  back: () => void;
  settings: () => void;
  siblings: ChatProject["threads"];
  directoryLoading: boolean;
  directoryReadStatus?: DirectoryReadStatus;
  retryDirectory: () => void;
  recentlyCreated: boolean;
  selectThread: (id: string) => void;
  allProjects: () => void;
  follow: boolean;
  responseNotifications: boolean;
}) {
  const c = usePalette();
  const insets = useSafeAreaInsets();
  const [lastTitle, setLastTitle] = useState(title ?? projectsMessages.thread);
  useEffect(() => {
    if (title) setLastTitle(title);
  }, [title]);
  const [fileLink, openFile] = useState<MobileFileLink | null>(null);
  const loadFile = useCallback(
    (link: MobileFileLink) => request<MobileFilePreview>(b, `/v1/threads/${id}/file-preview`, link),
    [b, id],
  );
  const searchFiles = useCallback(
    (query: string) => request<{ paths: string[] }>(b, `/v1/threads/${id}/file-search`, { query }),
    [b, id],
  );
  const session = useMemo(() => drafts.thread(projectId, id), [drafts, projectId, id]);
  const threadState = useSyncExternalStore(session.subscribe, session.get);
  const { draft: editor, progress, send: attempt, prompts, syncRevision } = threadState;
  const { text: draft, references, attachments } = editor;
  const attachmentsAvailable = attachmentAccess === "available";
  const op = attempt?.op ?? "";
  const posting = attempt?.phase === "posting" || attempt?.phase === "dispatching";
  const busy = posting || !!threadState.control?.busy;
  function edit(text: string) {
    session.update((state) =>
      state.draft.text === text
        ? state
        : {
            ...state,
            restoreSelection: undefined,
            draft: { ...state.draft, text, revision: state.draft.revision + 1 },
          },
    );
  }
  function setReferences(items: DraftReference[]) {
    session.update((state) => ({
      ...state,
      restoreSelection: undefined,
      draft: { ...state.draft, references: items, revision: state.draft.revision + 1 },
    }));
  }
  function setAttachments(items: MobileChatAttachment[]) {
    session.update((state) => ({
      ...state,
      draft: { ...state.draft, attachments: items, revision: state.draft.revision + 1 },
    }));
  }
  const [resourceHandle, setResourceHandle] = useState<string>();
  const loadResource = useCallback(
    (target: ResourceBrowseRequest) =>
      request<unknown>(b, `/v1/threads/${id}/resource-browse`, target).then(parseResourceBrowse),
    [b, id],
  );

  const [editing, setEditing] = useState<{
    key: string;
    original: string;
    text: string;
    references?: DraftReference[];
  } | null>(null);
  const [options, setOptions] = useState(() => cache.preferences.get(id) ?? {});
  const [sessionPermission, setSessionPermission] = useState(() => cache.cachedPermission(id));
  const permissionMode = effectivePermission(preference ?? "read-only", sessionPermission, grants);
  const [lines, history] = useState<Line[]>(() => cache.cachedHistory(id) ?? []),
    [historyState, setHistoryState] = useState<"loading" | "ready" | "error">(() =>
      cache.cachedHistory(id) ? "ready" : "loading",
    ),
    [notice, say] = useState("");
  const { revision: refresh, manual: refreshThread, invalidate } = useRefresh();
  const [accessLost, setAccessLost] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const {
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
  } = useTurnRecovery({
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
  });
  const questionOnline = active && visible && connected;
  const questions = useThreadQuestions({
    binding: b,
    thread: id,
    permitted: canReadProjects && !accessLost,
    online: questionOnline,
    operation: op,
    pendingCount: progress?.pendingQuestions,
    onSettled: () => {
      // Mobile-owned turns continue through their original reply stream. For desktop turns,
      // reconcile history without creating a prompt, replacing the receipt, or opening a socket.
      if (!op) invalidate();
    },
  });
  const question = questions.state?.row;
  const {
    scrollProps,
    showReturnToLatest,
    returnToLatest,
    atEnd,
    resumeFollowing,
    pauseFollowing,
  } = useTranscriptScroll({
    follow,
    ready:
      !!question ||
      (historyState === "ready" && (lines.length > 0 || prompts.length > 0 || !!attempt?.prompt)),
    bottomPadding: 18,
  });
  const waitingForPermission =
    permissionPending || (preference === "follow" && historyState === "loading");
  const canBrowse = active && !accessLost && canReadProjects;
  const browseFiles = canBrowse && visible ? searchFiles : undefined;
  const status = useThreadStatus(
    canBrowse && visible && !directory && !editing ? session : undefined,
  );
  const directoryContext = useMemo(
    () => ({ cache, thread: id, open: canBrowse ? setResourceHandle : undefined }),
    [cache, id, canBrowse],
  );
  useEffect(() => {
    if (!canBrowse) setResourceHandle(undefined);
  }, [canBrowse]);
  const { sessionModel, before, loadingOlder, loadOlder, refreshing } = useHistorySync({
    cache,
    id,
    projectId,
    session,
    active,
    visible,
    connected,
    refresh,
    syncRevision,
    atEnd,
    mounted,
    pauseFollowing,
    say,
    history,
    setSessionPermission,
    setOptions,
    setHistoryState,
    setAccessLost,
    canPoll: !op && ready && !busy && !editing && !directory && !fileLink,
  });
  const send = createSubmission({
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
  });
  const launchFirst = useEffectEvent(() => void send());
  const sendFirst =
    threadState.firstRevision !== undefined && threadState.firstRevision === editor.revision;
  useEffect(() => {
    if (
      !sendFirst ||
      session.get().firstRevision === undefined ||
      !active ||
      !visible ||
      !ready ||
      waitingForPermission ||
      accessLost ||
      (!!attachments.length && !attachmentsAvailable) ||
      op
    )
      return;
    session.update((state) => ({ ...state, firstRevision: undefined }));
    launchFirst();
  }, [
    sendFirst,
    session,
    active,
    visible,
    ready,
    waitingForPermission,
    accessLost,
    attachments.length,
    attachmentsAvailable,
    op,
  ]);
  const controlMode =
    attempt?.phase === "pending" && progress?.status === "pending"
      ? progress.controlMode
      : undefined;
  const control = createTurnControl({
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
  });
  const unconfirmedPrompt =
    (attempt?.phase === "unknown" || attempt?.phase === "dispatching") && !attempt.accepted
      ? attempt.prompt
      : undefined;
  const messages = useMemo<MobileTranscriptLine[]>(() => {
    if (accessLost) return [];
    if (!prompts.length && !unconfirmedPrompt) return lines;
    const optimistic = unconfirmedPrompt ? [...prompts, unconfirmedPrompt] : prompts;
    return [
      ...lines,
      ...outstandingPrompts(optimistic, lines).map(
        ({ op, text, resourceLabels, attachments, attachmentImages }) => ({
          role: "user" as const,
          id: op,
          text,
          resourceLabels,
          attachments,
          attachmentImages,
        }),
      ),
    ];
  }, [accessLost, lines, prompts, unconfirmedPrompt]);
  const editMessage = useCallback((key: string, original: string) => {
    setEditing({ key, original, text: original });
  }, []);
  const disabled =
    !active ||
    accessLost ||
    !ready ||
    busy ||
    (!computerPrompt(draft, references).trim() && !attachments.length) ||
    (op ? !controlMode || !!references.length || !!attachments.length : waitingForPermission) ||
    (!!attachments.length && !attachmentsAvailable);
  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior="padding"
      keyboardVerticalOffset={insets.top}
    >
      <Header
        title={title ?? lastTitle}
        subtitle={projectName}
        back={back}
        directory={() => {
          Keyboard.dismiss();
          showDirectory(true);
        }}
        refreshBusy={refreshing}
        refresh={() => {
          if (!refreshThread()) return;
          questions.refresh();
          if (watching && (trackingIssue || attempt?.phase === "unknown")) retryWatch((n) => n + 1);
        }}
      />
      <MotionModal
        visible={directory}
        transparent
        animationType="fade"
        onRequestClose={() => showDirectory(false)}
      >
        <View style={{ flex: 1, flexDirection: "row", backgroundColor: "rgba(0,0,0,.35)" }}>
          <SafeAreaView
            accessibilityViewIsModal
            edges={["top", "bottom"]}
            style={{
              width: "84%",
              maxWidth: 360,
              backgroundColor: c.page,
              paddingVertical: 8,
            }}
          >
            <View style={navigationStyles.drawerHeader}>
              <View style={navigationStyles.headingText}>
                <Text
                  accessibilityRole="header"
                  numberOfLines={2}
                  style={[navigationStyles.title, { color: c.ink }]}
                >
                  {projectName}
                </Text>
                {directoryReadStatus === "ready" && (!directoryLoading || siblings.length > 0) && (
                  <Text style={[navigationStyles.count, { color: c.soft }]}>
                    {projectsMessages.threadCount(siblings.length)}
                  </Text>
                )}
              </View>
              <IconButton
                name="close"
                label={projectsMessages.closeDirectory}
                onPress={() => showDirectory(false)}
              />
            </View>
            <DirectoryList
              rows={siblings}
              emptyDetail={projectsMessages.noVisibleThreads}
              loading={directoryLoading}
              readStatus={directoryReadStatus}
              onRetry={retryDirectory}
              selected={id}
              onSelect={(next) => {
                Keyboard.dismiss();
                showDirectory(false);
                selectThread(next);
              }}
            />
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                borderTopWidth: StyleSheet.hairlineWidth,
                borderColor: c.line,
                paddingTop: 8,
                paddingHorizontal: 16,
              }}
            >
              <Action
                icon="projects"
                label={projectsMessages.allProjects}
                onPress={() => {
                  showDirectory(false);
                  allProjects();
                }}
              />
              <IconButton
                name="settings-outline"
                label={projectsMessages.settings}
                onPress={() => {
                  showDirectory(false);
                  settings();
                }}
              />
            </View>
          </SafeAreaView>
          <ControlPressable
            accessibilityRole="button"
            accessibilityLabel={projectsMessages.collapseDirectory}
            style={{ flex: 1 }}
            onPress={() => showDirectory(false)}
          />
        </View>
      </MotionModal>
      <View style={{ flex: 1 }}>
        <ResourceDirectory.Provider value={directoryContext}>
          <TranscriptRows
            onFile={openFile}
            loadFile={active && !accessLost ? loadFile : undefined}
            history={messages}
            progress={accessLost ? null : progress}
            onEdit={
              active && ready && !busy && !op && historyState === "ready" ? editMessage : undefined
            }
            scrollProps={scrollProps}
            header={
              <View style={{ gap: 12 }}>
                {before &&
                  historyState === "ready" &&
                  (loadingOlder ? (
                    <LoadingSkeleton
                      page="control"
                      label={projectsMessages.loadingEarlierMessages}
                    />
                  ) : (
                    <Action
                      label={projectsMessages.showEarlierMessages}
                      disabled={!active || accessLost}
                      onPress={() => void loadOlder()}
                    />
                  ))}
                {canBrowse && resourceHandle && (
                  <ResourcePreview
                    key={resourceHandle}
                    handle={resourceHandle}
                    load={loadResource}
                    close={() => setResourceHandle(undefined)}
                  />
                )}
                {active && !accessLost && fileLink && (
                  <LinkedFilePreview
                    key={fileLink.ticket}
                    link={fileLink}
                    load={loadFile}
                    close={() => openFile(null)}
                  />
                )}
              </View>
            }
            footer={
              <View style={{ gap: 12 }}>
                {active &&
                  !recentlyCreated &&
                  historyState === "loading" &&
                  !messages.length &&
                  !question &&
                  !progress &&
                  !op && <LoadingSkeleton page="history" label={projectsMessages.syncingHistory} />}
                {historyState === "ready" && !messages.length && !question && !progress && !op && (
                  <Text style={{ color: c.soft }}>{projectsMessages.noHistory}</Text>
                )}
                {historyState === "error" && (
                  <Text accessibilityLiveRegion="polite" style={{ color: c.soft }}>
                    {accessLost
                      ? projectsMessages.threadInaccessible
                      : projectsMessages.historySyncFailed}
                  </Text>
                )}
                {!accessLost && (posting || (attempt?.phase === "pending" && !trackingIssue)) && (
                  <ResponseStatus
                    status="pending"
                    label={posting ? projectsMessages.sending : undefined}
                  />
                )}
                {!accessLost &&
                  progress &&
                  progress.status !== "pending" &&
                  progress.status !== "completed" && <ResponseStatus status={progress.status} />}
                {!accessLost && threadState.terminalIssue && (
                  <ResponseStatus status="failed" label={threadState.terminalIssue} />
                )}
                {!accessLost &&
                  threadState.failedReplacement &&
                  !lines.some(
                    (line) => line.role === "user" && line.text === threadState.failedReplacement,
                  ) && (
                    <Text selectable style={{ color: c.ink }}>
                      {threadState.failedReplacement}
                    </Text>
                  )}
                {!accessLost && showCompleted && responseNotifications && (
                  <ResponseStatus status="completed" />
                )}
                {!accessLost && attempt?.phase === "unknown" && attempt.replacement && (
                  <Text selectable style={{ color: c.ink }}>
                    {attempt.replacement.text}
                  </Text>
                )}
                {!!notice && (
                  <Text accessibilityLiveRegion="polite" style={{ color: c.soft }}>
                    {notice}
                  </Text>
                )}
                {question && (
                  <PendingQuestion
                    key={question.id}
                    row={question}
                    remaining={questions.state?.remaining ?? 0}
                    disabled={!questionOnline || !!questions.state?.disabled}
                    submitting={!!questions.state?.submitting}
                    submit={(answers) => void questions.submit({ id: question.id, answers })}
                  />
                )}
                {!!questions.state?.notice && (
                  <Text accessibilityLiveRegion="polite" style={{ color: c.soft }}>
                    {questions.state.notice}
                  </Text>
                )}
                {!!trackingIssue && !checkReply && (
                  <Text accessibilityLiveRegion="polite" style={{ color: c.soft }}>
                    {trackingIssue}
                  </Text>
                )}
              </View>
            }
          />
        </ResourceDirectory.Provider>
        {showReturnToLatest && <ReturnToLatest onPress={returnToLatest} />}
      </View>
      {active && canApprove && !accessLost && (
        <PendingApprovals binding={b} thread={id} tracking={!!op} />
      )}
      {editing && (
        <MotionModal visible animationType="slide" onRequestClose={() => setEditing(null)}>
          <SafeAreaView style={{ flex: 1, backgroundColor: c.page, padding: 16, gap: 12 }}>
            <Text accessibilityRole="header" style={{ color: c.ink, fontSize: 20 }}>
              {projectsMessages.editMessage}
            </Text>
            <Text style={{ color: c.soft }}>{projectsMessages.resendExplanation}</Text>
            <Composer
              thread={id}
              cache={cache}
              controls={null}
              searchFiles={browseFiles}
              draft={editing.text}
              references={editing.references ?? []}
              editLabels={{
                input: projectsMessages.editMessageContent,
                send: projectsMessages.saveAndResend,
              }}
              editable={!op && !busy}
              onChange={(text) => setEditing((prev) => prev && { ...prev, text })}
              changeReferences={(references) =>
                setEditing((prev) => prev && { ...prev, references })
              }
              disabled={
                !active ||
                !ready ||
                waitingForPermission ||
                busy ||
                !!op ||
                !editing.text.trim() ||
                (editing.text === editing.original && !editing.references?.length)
              }
              onSend={() => void send(editing)}
            />
            <Action
              label={projectsMessages.cancel}
              disabled={busy}
              onPress={() => setEditing(null)}
            />
          </SafeAreaView>
        </MotionModal>
      )}
      {!accessLost && !!threadState.sendIssue && (
        <Text accessibilityLiveRegion="polite" style={{ color: c.soft, paddingHorizontal: 16 }}>
          {threadState.sendIssue}
        </Text>
      )}
      {checkReply ? (
        <ReceiptStatusRow
          label={
            attempt?.accepted
              ? projectsMessages.replyUnverified
              : projectsMessages.deliveryUnverified
          }
          detail={trackingIssue}
          busy={resolvingReceipt}
          onFinish={
            canResolveReceipt && attempt?.unresolvedReceipt
              ? () => askToFinishTracking(op)
              : undefined
          }
          onCheck={() => {
            if (refreshThread()) retryWatch((n) => n + 1);
          }}
        />
      ) : receiptError ? (
        <ReceiptStatusRow
          label={projectsMessages.receiptUnreadable}
          onCheck={() => retryReceiptRead((n) => n + 1)}
        />
      ) : !accessLost && attempt?.phase === "final" && threadState.receiptReleaseFailed ? (
        <ReceiptStatusRow
          label={projectsMessages.finishedReceiptNotCleared}
          onCheck={() => void releaseReceipt(op, false)}
        />
      ) : null}
      {!accessLost && canReadProjects && (
        <DraftQueue
          session={session}
          state={threadState}
          running={!!op}
          busy={busy || !active || !!editing}
        />
      )}
      <ThreadOptions
        grants={grants}
        preference={preference ?? "read-only"}
        permissionMode={permissionMode}
        permissionError={permissionError}
        permissionPending={permissionPending}
        choosePermission={choosePermission}
        inherited={sessionModel}
        value={options}
        disabled={!active || !ready || accessLost}
        catalog={catalog}
        error={catalogError}
        retry={retryCatalog}
        change={(next) => {
          cache.preferences.set(id, next);
          setOptions(next);
        }}
      >
        {(toolbar, commands) => (
          <Composer
            computerAllowed
            thread={id}
            cache={cache}
            attachments={attachments}
            attachmentAccess={
              accessLost || !canReadProjects
                ? "denied"
                : posting || editing
                  ? "waiting"
                  : !ready || waitingForPermission
                    ? "checking"
                    : attachmentAccess
            }
            attachmentPickerPaused={!active || !visible}
            retryAttachmentAccess={retryCatalog}
            changeAttachments={setAttachments}
            references={references}
            openResource={canBrowse ? setResourceHandle : undefined}
            changeReferences={setReferences}
            controls={toolbar}
            commands={status.command ? [...commands, status.command] : commands}
            searchFiles={editing ? undefined : browseFiles}
            draft={draft}
            onChange={edit}
            initialSelection={editor.selection}
            restoreSelection={threadState.restoreSelection}
            onSelectionChange={(selection) =>
              session.update((state) =>
                state.draft.selection.start === selection.start &&
                state.draft.selection.end === selection.end
                  ? state
                  : { ...state, restoreSelection: undefined, draft: { ...state.draft, selection } },
              )
            }
            onSend={() => void (op ? control("steer") : send())}
            running={attempt?.phase === "pending"}
            onStop={
              controlMode && active && !accessLost && !busy
                ? () => void control("interrupt")
                : undefined
            }
            disabled={disabled}
          />
        )}
      </ThreadOptions>
      {status.open && (
        <ThreadStatusSheet
          title={title ?? lastTitle}
          project={projectName}
          history={historyState}
          value={options}
          inherited={sessionModel}
          models={catalog?.models}
          permission={waitingForPermission ? undefined : permissionMode}
          collaborators={{ binding: b, projectId, threadId: id, connected }}
          close={status.close}
        />
      )}
    </KeyboardAvoidingView>
  );
}
