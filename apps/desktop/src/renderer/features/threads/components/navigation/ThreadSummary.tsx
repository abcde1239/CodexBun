import {
  ExternalChildren,
  useExternalRows,
  type ExternalTaskRoute,
} from "../../../externalAgents/ExternalChildren";
import { threadSummary as messages } from "../../locale";
import { locale } from "@codexbun/presentation/locale";
import { GeneratedArtifactPreview } from "@renderer/features/messages/components/GeneratedArtifactPreview";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { listAttachedThreads } from "@renderer/services/conversations/sidechat";
import { getGitWorktreeStatus } from "@renderer/services/projectTools/gitWorktree";
import { fileIcon, ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { ResourceIcon } from "@renderer/features/composer/components/resources/ResourceMention";
import type { GitWorktreeStatus } from "@shared/git/gitWorktree";
import type { Workspace } from "@shared/workspace/workspace";
import type { ChatState } from "../../state/chatState";
import { projectThreadSummary } from "../../utils/threadSummarySources";
import { RevealCommand } from "../../state/commandReveal";
import {
  checkFreshness,
  checkTitle,
  latestThreadCheck,
  ThreadCheckChanges,
} from "../../state/threadChecks";
import { ChildTaskList } from "../activity/ChildTaskList";
import { UserAttachments } from "../messages/UserAttachments";
import type { RestoredTurn } from "@shared/conversation/conversation";
import { useSummarySourceIcons } from "../../hooks/useSummarySourceIcons";
import "./thread-summary.css";

export function ThreadSummaryTrigger({
  id,
  open,
  label,
  buttonRef,
  onToggle,
}: {
  id: string;
  open: boolean;
  label: string;
  buttonRef: Ref<HTMLButtonElement>;
  onToggle: () => void;
}) {
  return (
    <button
      ref={buttonRef}
      className="thread-summary-trigger"
      type="button"
      aria-label={label}
      data-hover-tag={label}
      aria-expanded={open}
      aria-controls={id}
      onClick={onToggle}
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor">
        <circle cx="5" cy="6.5" r="1.75" />
        <circle cx="5" cy="13.5" r="1.75" />
        <path d="M10 6.5h6m-6 7h6" />
      </svg>
    </button>
  );
}

const lineCount = new Intl.NumberFormat(locale);

type Repository =
  | { phase: "loading" | "pending" }
  | { phase: "unavailable" | "error" }
  | {
      phase: "ready";
      autoOpen: boolean;
      branch: string | null;
      lines?: GitWorktreeStatus["stagedLines"];
    };

export function useSummaryRepository(path: string, route: string | null): Repository {
  const [result, setResult] = useState<{ route: string; repository: Repository }>();
  useEffect(() => {
    if (!route) return;
    let current = true;
    let withinBudget = true;
    const publish = (repository: Repository) => {
      if (current) setResult({ route, repository });
    };
    // A slow worktree is still available on demand without moving the transcript.
    const timer = setTimeout(() => {
      withinBudget = false;
      publish({ phase: "pending" });
    }, 250);
    const start = () => {
      if (document.hidden || !current) return;
      document.removeEventListener("visibilitychange", start);
      void getGitWorktreeStatus(path)
        .then(
          (status) =>
            publish(
              status.isRepository
                ? {
                    phase: "ready",
                    branch: status.branch,
                    lines: status.stagedLines,
                    autoOpen:
                      withinBudget &&
                      (status.truncated ||
                        status.entries.length > 0 ||
                        Boolean(status.stagedLines?.added || status.stagedLines?.removed)),
                  }
                : { phase: "unavailable" },
            ),
          () => publish({ phase: "error" }),
        )
        .finally(() => clearTimeout(timer));
    };
    if (document.hidden) document.addEventListener("visibilitychange", start);
    else start();
    return () => {
      document.removeEventListener("visibilitychange", start);
      current = false;
      clearTimeout(timer);
    };
  }, [path, route]);
  if (!route) return { phase: "unavailable" };
  return result?.route === route ? result.repository : { phase: "loading" };
}

function SummarySection({
  title,
  action,
  children,
  className,
  defaultExpanded = true,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  defaultExpanded?: boolean;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(defaultExpanded);
  return (
    <section className={className}>
      <h2>
        <button
          className="thread-summary-section"
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          {title}
        </button>
        {action}
      </h2>
      <div id={id} hidden={!expanded}>
        {expanded || defaultExpanded ? children : null}
      </div>
    </section>
  );
}

type SummaryAttachmentGroup = {
  id: string | number;
  turnId?: string;
  images?: RestoredTurn["imageAttachments"];
  files?: RestoredTurn["fileAttachments"];
};

type AttachedThread = { id: string; title: string };
const attachedThreadsChanged = "codexbun:attached-threads-changed";

function useAttachedThreads(workspacePath: string, parentThreadId: string, enabled: boolean) {
  const [result, setResult] = useState<{
    workspacePath: string;
    parentThreadId: string;
    threads: AttachedThread[];
  }>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    let generation = 0;
    const refresh = async () => {
      const request = ++generation;
      try {
        const threads = await listAttachedThreads({ workspacePath, parentThreadId });
        if (current && request === generation)
          setResult({ workspacePath, parentThreadId, threads });
      } catch {
        // Keep the last successful list for this parent on a transient refresh failure.
      }
    };
    window.addEventListener(attachedThreadsChanged, refresh);
    void refresh();
    return () => {
      current = false;
      window.removeEventListener(attachedThreadsChanged, refresh);
    };
  }, [workspacePath, parentThreadId, enabled]);
  return enabled &&
    result?.workspacePath === workspacePath &&
    result.parentThreadId === parentThreadId
    ? result.threads
    : [];
}

export function ThreadSummary({
  repository,
  workspace,
  visible,
  turns,
  projection,
  attachmentGroups,
  threadId,
  isChildThread = false,
  onContentChange,
  onAddSource,
  onOpenChanges,
  onOpenSideChat,
  onOpenExternalTask,
  onOpenChild,
  childNavigationBlocked,
  restoreChildFocus,
  onRestoreChildFocus,
  onEscape,
}: {
  repository: Repository;
  workspace: Workspace;
  visible: boolean;
  turns?: ChatState["turns"];
  projection?: ReturnType<typeof projectThreadSummary>;
  threadId: string;
  isChildThread?: boolean;
  attachmentGroups?: readonly SummaryAttachmentGroup[];
  onContentChange: (available: boolean) => void;
  onAddSource?: () => void;
  onOpenChanges: () => void;
  onOpenSideChat?: (thread: AttachedThread, opener: HTMLButtonElement) => void;
  onOpenExternalTask?: (task: ExternalTaskRoute, opener: HTMLButtonElement) => void;
  onOpenChild?: (childId: string, name?: string) => Promise<boolean>;
  childNavigationBlocked?: boolean;
  restoreChildFocus?: string;
  onRestoreChildFocus?: (row: HTMLElement, child: string) => void;
  onEscape: () => void;
}) {
  const { sources, childIds } = useMemo(
    () => projection ?? projectThreadSummary(turns ?? [], threadId),
    [turns, threadId, projection],
  );
  const revealCommand = useContext(RevealCommand);
  const checkChanges = useContext(ThreadCheckChanges);
  const check = useMemo(
    () => (!projection && turns ? latestThreadCheck(turns, threadId, checkChanges) : undefined),
    [projection, turns, threadId, checkChanges],
  );
  const latestTurn = turns?.findLast((turn) => turn.threadId === threadId && turn.turnId);
  const [allSources, setAllSources] = useState(false);
  const attachedThreads = useAttachedThreads(workspace.path, threadId, Boolean(onOpenSideChat));
  const sourceIcons = useSummarySourceIcons(
    workspace.path,
    visible && sources.mcpServers.length > 0,
  );
  const outputs = useMemo(
    () =>
      (turns ?? [])
        .filter((turn) => turn.threadId === threadId && turn.turnId)
        .flatMap((turn) =>
          turn.items.flatMap((item) =>
            item.kind === "generatedArtifact" &&
            item.artifact.threadId === threadId &&
            item.artifact.turnId === turn.turnId
              ? [item.artifact]
              : [],
          ),
        ),
    [turns, threadId],
  );
  const attachments = useMemo(
    () =>
      attachmentGroups ??
      (turns ?? []).flatMap((turn): SummaryAttachmentGroup[] => {
        const { turnId } = turn;
        if (turn.threadId !== threadId || !turnId) return [];
        return [turn, ...(turn.followUps ?? [])].flatMap((input, index) =>
          input.imageAttachments?.length || input.fileAttachments?.length
            ? [
                {
                  id: JSON.stringify([turnId, index]),
                  turnId,
                  images: input.imageAttachments,
                  files: input.fileAttachments,
                },
              ]
            : [],
        );
      }),
    [attachmentGroups, turns, threadId],
  );
  const attachmentRows = attachments.flatMap(({ id, turnId, images, files }) => [
    ...(images ?? []).map((image) => ({
      id: JSON.stringify([id, "image", image.index]),
      turnId,
      images: [image],
      files: undefined,
    })),
    ...(files ?? []).map((file) => ({
      id: JSON.stringify([id, "file", file.index]),
      turnId,
      images: undefined,
      files: [file],
    })),
  ]);
  const unlistedImages = sources.imageCount - attachmentRows.filter((row) => row.images).length;
  const sourceRows = [
    ...(unlistedImages > 0
      ? [
          {
            kind: "image" as const,
            icon: "image" as const,
            text: messages.imageCount(lineCount.format(unlistedImages)),
          },
        ]
      : []),
    ...sources.mcpServers.map((text) => ({ kind: "mcp" as const, icon: "server" as const, text })),
    ...sources.fileLabels.map((text) => ({
      kind: "commandFile" as const,
      icon: fileIcon(text),
      text,
    })),
  ];
  const sourceCount = attachmentRows.length + sourceRows.length;
  const hasSources = sourceCount > 0;
  const [preview, setPreview] = useState<string>();
  const listId = useId();
  const task = isChildThread
    ? turns?.find((turn) => turn.threadId === threadId && turn.turnId)?.prompt.trim()
    : undefined;
  const external = useExternalRows(workspace.path, threadId, !isChildThread, visible);
  const hasChildren = childIds.length > 0 || external.rows.length > 0;
  const available =
    Boolean(check) ||
    outputs.length > 0 ||
    Boolean(task) ||
    hasSources ||
    hasChildren ||
    attachedThreads.length > 0 ||
    (repository.phase === "ready" && repository.autoOpen);
  useLayoutEffect(() => onContentChange(available), [available, onContentChange]);
  return (
    <aside
      className="thread-summary"
      aria-label={messages.summary}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault();
          event.stopPropagation();
          onEscape();
        }
      }}
    >
      {task && (
        <SummarySection title={messages.childPrompt} defaultExpanded={false}>
          <p className="thread-summary-task" dir="auto">
            {task}
          </p>
        </SummarySection>
      )}
      {repository.phase === "loading" ||
      repository.phase === "pending" ||
      repository.phase === "ready" ? (
        <SummarySection title={messages.changes}>
          {repository.phase !== "ready" ? (
            <div className="thread-summary-pending" role="status">
              <LoadingSkeleton scene="repository" label={messages.readingChanges} />
            </div>
          ) : (
            <button className="thread-summary-repo" type="button" onClick={onOpenChanges}>
              <ToolIcon name="changes" className="summary-icon summary-icon-changes" />
              <span
                className="thread-summary-repo-name"
                title={`${workspace.name}${repository.branch ? ` · ${repository.branch}` : ""}`}
              >
                <bdi>{workspace.name}</bdi>
                {repository.branch && (
                  <>
                    {" "}
                    · <bdi>{repository.branch}</bdi>
                  </>
                )}
              </span>
              {repository.lines && (
                <span
                  className="thread-summary-lines"
                  dir="ltr"
                  role="img"
                  aria-label={messages.stagedLines(
                    repository.lines.added,
                    repository.lines.removed,
                  )}
                  title={messages.stagedLinesHelp}
                >
                  <span aria-hidden="true">+{lineCount.format(repository.lines.added)}</span>{" "}
                  <span aria-hidden="true">-{lineCount.format(repository.lines.removed)}</span>
                </span>
              )}
            </button>
          )}
        </SummarySection>
      ) : repository.phase === "unavailable" &&
        (check || task || outputs.length || hasSources || hasChildren || onOpenSideChat) ? null : (
        <p role="status">
          {repository.phase === "error" ? messages.changesFailed : messages.empty}
        </p>
      )}
      {outputs.length > 0 && (
        <SummarySection title={messages.outputs}>
          <ul>
            {outputs.map((artifact) => {
              const key = JSON.stringify([artifact.turnId, artifact.itemId]);
              return (
                <li key={key}>
                  <button
                    type="button"
                    className="thread-summary-repo"
                    aria-expanded={preview === key}
                    onClick={() => setPreview(preview === key ? undefined : key)}
                  >
                    <ToolIcon name="image" className="summary-icon summary-icon-image" />
                    <bdi>{artifact.filename}</bdi>
                  </button>
                  {preview === key && <GeneratedArtifactPreview artifact={artifact} />}
                </li>
              );
            })}
          </ul>
        </SummarySection>
      )}
      {check && (
        <SummarySection title="项目检查">
          {revealCommand ? (
            <button
              type="button"
              className="thread-summary-repo thread-summary-check"
              aria-label={`定位原命令：${checkTitle(check)}；${checkFreshness(check)}`}
              onClick={() => revealCommand(check)}
            >
              <span dir="auto">{checkTitle(check)}</span>
              <span className="thread-summary-check-freshness">{checkFreshness(check)}</span>
            </button>
          ) : (
            <div className="thread-summary-check">
              <span dir="auto">{checkTitle(check)}</span>
              <span className="thread-summary-check-freshness">{checkFreshness(check)}</span>
            </div>
          )}
        </SummarySection>
      )}
      {onOpenSideChat && attachedThreads.length > 0 && (
        <SummarySection title={messages.sideChat}>
          {attachedThreads.map((thread) => (
            <button
              key={thread.id}
              type="button"
              className="thread-summary-repo"
              onClick={(event) => onOpenSideChat(thread, event.currentTarget)}
            >
              <ToolIcon name="chat" className="summary-icon summary-icon-sidechat" />
              <span className="thread-summary-repo-name">{thread.title}</span>
            </button>
          ))}
        </SummarySection>
      )}
      {hasChildren && (
        <section className="thread-summary-child-group">
          <ChildTaskList
            ids={childIds}
            workspacePath={workspace.path}
            parentThreadId={threadId}
            parentRunning={latestTurn?.status === "pending"}
            activityKey={JSON.stringify([
              latestTurn?.turnId,
              latestTurn?.status,
              latestTurn?.childCompletionId,
            ])}
            visible={visible}
            onOpen={onOpenChild}
            blocked={childNavigationBlocked}
            restoreFocus={restoreChildFocus}
            onRestoreFocus={onRestoreChildFocus}
            external={
              external.rows.length
                ? {
                    count: external.rows.length,
                    content: <ExternalChildren {...external} onOpen={onOpenExternalTask} />,
                  }
                : undefined
            }
          />
        </section>
      )}
      {hasSources && (
        <SummarySection
          title={messages.sources}
          className="thread-summary-sources"
          action={
            onAddSource && (
              <button
                type="button"
                className="thread-summary-add"
                aria-label={messages.addAttachment}
                title={messages.addAttachment}
                onClick={onAddSource}
              >
                <ToolIcon name="add" />
              </button>
            )
          }
        >
          <ul id={listId}>
            {(allSources ? attachmentRows : attachmentRows.slice(0, 3)).map(
              ({ id, turnId, images, files }) => (
                <li key={JSON.stringify([threadId, id])}>
                  <UserAttachments
                    layout="source"
                    images={images}
                    files={files}
                    workspacePath={turnId ? workspace.path : undefined}
                    threadId={threadId}
                    turnId={turnId}
                  />
                </li>
              ),
            )}
            {(allSources
              ? sourceRows
              : sourceRows.slice(0, Math.max(0, 3 - attachmentRows.length))
            ).map(({ kind, icon, text }) => {
              const attachment = kind === "image";
              const fallback = (
                <ToolIcon
                  file={kind === "commandFile"}
                  name={icon}
                  className={`summary-icon summary-icon-${icon}`}
                />
              );
              return (
                <li key={`${kind}:${text}`}>
                  {kind === "mcp" ? (
                    <ResourceIcon
                      kind="apps"
                      presentation={sourceIcons?.get(text.toLowerCase())}
                      fallback={fallback}
                    />
                  ) : (
                    fallback
                  )}
                  {!attachment && <span className="chat-sr-only">{messages[kind].prefix}</span>}
                  <bdi title={attachment ? text : messages[kind].description(text)}>{text}</bdi>
                </li>
              );
            })}
          </ul>
          {sourceCount > 3 && (
            <button
              type="button"
              className="thread-summary-repo thread-summary-more"
              aria-controls={listId}
              aria-expanded={allSources}
              onClick={() => setAllSources(!allSources)}
            >
              <ToolIcon name="sources" className="summary-icon summary-icon-sources" />
              {allSources ? messages.collapseSources : messages.showAllSources}
            </button>
          )}
        </SummarySection>
      )}
    </aside>
  );
}
