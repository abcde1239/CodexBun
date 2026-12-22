import {
  TextSelection,
  type SelectionActions,
} from "@renderer/interactions/selection/TextSelection";
import { usePageVisible } from "@renderer/services/platform/usePageVisible";
import { getEarlierHistory } from "@renderer/services/conversations/conversation";
import type { ChatAction } from "../state/chatState";
import {
  useEffect,
  useCallback,
  type Dispatch,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranscriptScroll } from "@renderer/features/messages/hooks/useTranscriptScroll";
import type { ChatState } from "../state/chatState";
import { TurnNavigation } from "./navigation/TurnNavigation";
import type { CommandTarget } from "../state/commandReveal";

const initialSize = 2;
const historyBatch = 4;
const pageSize = 12;

export type TranscriptReveal = {
  turnId: string;
  command?: CommandTarget;
  finish: (found: boolean) => void;
};

export function ChatTranscript({
  turns,
  busy,
  resumeFollowing,
  children,
  reveal,
  historyStatus,
  workspacePath,
  dispatch,
  selectionActions,
  foreground = true,
}: {
  workspacePath?: string;
  dispatch?: Dispatch<ChatAction>;
  selectionActions?: SelectionActions;
  foreground?: boolean;
  busy?: boolean;
  turns: ChatState["turns"];
  resumeFollowing: { current: (() => void) | null };
  children: ReactNode | ((start: number) => ReactNode);
  reveal?: TranscriptReveal;
  historyStatus?: string;
}) {
  const [away, setAway] = useState(false);
  const owner = turns[0]?.requestId;
  const initial = Math.max(0, turns.length - initialSize);
  const [windowStart, setWindowStart] = useState(() => ({ owner, index: initial }));
  const start =
    typeof children !== "function"
      ? 0
      : windowStart.owner === owner
        ? Math.min(windowStart.index, initial)
        : initial;
  const scroll = useTranscriptScroll(turns.at(-1), setAway, turns[start]?.requestId);
  const { viewportRef, contentRef, pauseFollowing } = scroll;
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null);
  const [jumpIndex, setJumpIndex] = useState<number>();
  const jumpEarlier = useCallback(
    (index: number) => {
      setWindowStart({ owner, index: Math.max(0, index - 2) });
      setJumpIndex(index);
    },
    [owner],
  );
  // Freeze the oldest mounted turn when new messages arrive, not the number of visible rows.
  useLayoutEffect(() => {
    // Fill a short viewport from local history before requesting older host pages.
    const pane = viewportRef.current;
    const fill =
      start > 0 &&
      turns.length - start < pageSize &&
      !away &&
      !reveal &&
      pane &&
      pane.clientHeight > 0 &&
      pane.scrollHeight <= pane.clientHeight + 32;
    if (fill) {
      const limit = turns.length - start < historyBatch ? historyBatch : pageSize;
      setWindowStart({ owner, index: Math.max(0, turns.length - limit) });
    } else if (windowStart.owner !== owner) setWindowStart({ owner, index: start });
  }, [owner, start, windowStart.owner, turns.length, away, reveal, viewportRef]);
  const before = turns[0]?.historyBefore,
    threadId = turns[0]?.threadId;
  // The host can return just the last turn first. Keep its bottom edge stable even
  // when the following page exhausts the cursor and removes the older button.
  const [pagedThread, setPagedThread] = useState(before ? threadId : undefined);
  useLayoutEffect(() => {
    if (before) setPagedThread(threadId);
    else if (pagedThread !== threadId) setPagedThread(undefined);
  }, [before, threadId, pagedThread]);
  const pending = useRef<symbol | undefined>(undefined);
  const [fetching, setFetching] = useState(false);
  const [failed, setFailed] = useState<string>();
  const pageVisible = usePageVisible();
  const enabled = foreground && !busy && historyStatus === "ready";
  useLayoutEffect(() => {
    pending.current = undefined;
    setFetching(false);
    setFailed(undefined);
    return () => {
      pending.current = undefined;
    };
  }, [before, enabled, workspacePath, threadId]);
  const fetchEarlier = useCallback(
    async (manual = false) => {
      if (!enabled || !workspacePath || !dispatch || !before || !threadId || pending.current)
        return;
      const token = Symbol();
      pending.current = token;
      setFetching(true);
      try {
        const rows = await getEarlierHistory(
          workspacePath,
          threadId,
          before,
          turns.length === 1 ? 3 : historyBatch,
        );
        if (pending.current !== token) return;
        const row = contentRef.current?.querySelector<HTMLElement>(":scope > [data-turn-index]");
        if (row && (manual || away)) {
          pauseFollowing();
          anchor.current = { row, top: row.getBoundingClientRect().top };
        }
        if (rows[0])
          setWindowStart({ owner: JSON.stringify([rows[0].threadId, rows[0].turnId]), index: 0 });
        dispatch({ type: "prependHistory", threadId, before, workspacePath, turns: rows });
      } catch {
        if (pending.current === token) setFailed(before);
      } finally {
        if (pending.current === token) {
          pending.current = undefined;
          setFetching(false);
        }
      }
    },
    [
      enabled,
      workspacePath,
      dispatch,
      before,
      threadId,
      turns.length,
      contentRef,
      away,
      pauseFollowing,
    ],
  );
  useEffect(() => {
    if (!pageVisible || !before || failed === before || !enabled || fetching) return;
    const seeking = reveal && !reveal.command && !turns.some((t) => t.turnId === reveal.turnId);
    const pane = viewportRef.current;
    const needsMore =
      pane &&
      pane.clientHeight > 0 &&
      pane.scrollHeight <= pane.clientHeight + 32 &&
      turns.length < pageSize;
    if (!seeking && (start > 0 || (!needsMore && turns.length >= historyBatch))) return;
    const timer = setTimeout(() => void fetchEarlier(), seeking ? 0 : 100);
    return () => clearTimeout(timer);
  }, [
    pageVisible,
    before,
    failed,
    enabled,
    fetching,
    reveal,
    turns,
    fetchEarlier,
    viewportRef,
    start,
  ]);
  function loadOlder() {
    if (busy || anchor.current) return;
    if (!start) {
      void fetchEarlier(true);
      return;
    }
    const row = contentRef.current?.querySelector<HTMLElement>(":scope > [data-turn-index]");
    if (!row) return;
    pauseFollowing();
    anchor.current = { row, top: row.getBoundingClientRect().top };
    setWindowStart({ owner, index: Math.max(0, start - pageSize) });
  }
  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = null;
    const pane = viewportRef.current;
    if (saved && pane?.contains(saved.row)) {
      pane.scrollTop += saved.row.getBoundingClientRect().top - saved.top;
      pauseFollowing();
    }
  }, [start, owner, pauseFollowing, viewportRef]);
  useLayoutEffect(() => {
    const pane = viewportRef.current;
    if (jumpIndex === undefined || !pane) return;
    const row = contentRef.current?.querySelector<HTMLElement>(
      `:scope > [data-turn-index="${jumpIndex}"]`,
    );
    if (row) {
      pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
      pauseFollowing();
      pane.focus({ preventScroll: true });
    }
    setJumpIndex(undefined);
  }, [jumpIndex, viewportRef, contentRef, pauseFollowing]);
  useLayoutEffect(() => {
    const pane = viewportRef.current;
    if (!pane || !reveal || busy) return;
    if (historyStatus === "failed") {
      reveal.finish(false);
      return;
    }
    if (historyStatus !== "ready") return;
    const command = reveal.command;
    const index = turns.findIndex(
      (turn) => turn.turnId === reveal.turnId && (!command || turn.threadId === command.threadId),
    );
    if (index < 0 && !command && before && failed !== before) return;
    if (index >= 0 && index < start) {
      setWindowStart({ owner, index: Math.max(0, index - 2) });
      return;
    }
    const row = contentRef.current?.querySelector<HTMLElement>(
      `:scope > [data-turn-index="${index}"]`,
    );
    if (!row) {
      reveal.finish(false);
      return;
    }
    function jump() {
      if (!pane?.clientHeight || !row || pane.closest("[hidden], [inert]")) return false;
      let target = row;
      if (command) {
        const details = Array.from(
          row.querySelectorAll<HTMLDetailsElement>("details[data-command-id]"),
        ).find((entry) => entry.dataset.commandId === command.itemId);
        const summary = details?.querySelector<HTMLElement>(":scope > summary");
        if (!details || !summary || details.closest("[hidden], [inert]")) {
          reveal?.finish(false);
          return true;
        }
        for (
          let disclosure: HTMLDetailsElement | null = details;
          disclosure && row.contains(disclosure);
          disclosure = disclosure.parentElement?.closest("details") ?? null
        )
          disclosure.open = true;
        target = summary;
      }
      pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
      pauseFollowing();
      target.focus({ preventScroll: true });
      reveal?.finish(true);
      return true;
    }
    if (jump() || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (jump()) observer.disconnect();
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [
    before,
    failed,
    busy,
    contentRef,
    historyStatus,
    pauseFollowing,
    reveal,
    turns,
    viewportRef,
    owner,
    start,
  ]);
  useLayoutEffect(() => {
    resumeFollowing.current = scroll.resumeFollowing;
    return () => {
      resumeFollowing.current = null;
    };
  }, [resumeFollowing, scroll.resumeFollowing]);
  return (
    <>
      <div
        className="chat-transcript"
        data-paged-history={threadId && (before || pagedThread === threadId) ? "" : undefined}
        ref={scroll.viewportRef}
        tabIndex={0}
        aria-busy={busy || undefined}
        role="region"
        aria-label="对话记录"
        onScroll={(event) => {
          scroll.onScroll(event);
          const pane = event.currentTarget;
          if (
            pane.clientHeight &&
            pane.scrollTop < 120 &&
            pane.scrollHeight - pane.clientHeight - pane.scrollTop > 32
          )
            loadOlder();
        }}
      >
        {foreground && selectionActions && (
          <TextSelection viewport={viewportRef} actions={selectionActions} />
        )}
        <div className="chat-column" ref={scroll.contentRef}>
          {(start > 0 || before) && (
            <button
              type="button"
              className="transcript-older"
              disabled={busy || fetching}
              onClick={loadOlder}
            >
              加载更早的消息
            </button>
          )}
          {typeof children === "function" ? children(start) : children}
        </div>
      </div>
      {turns.length > 0 && (
        <TurnNavigation
          start={start}
          onEarlier={jumpEarlier}
          turns={turns}
          viewport={scroll.viewportRef}
          content={scroll.contentRef}
        />
      )}
      {away && (
        <button
          className="transcript-jump"
          type="button"
          aria-label="回到底部"
          data-hover-tag="回到底部"
          onClick={() => {
            const el = scroll.viewportRef.current;
            if (!el) return;
            el.scrollTop = el.scrollHeight;
            scroll.resumeFollowing();
            setAway(false);
            el.focus({ preventScroll: true });
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 4v16m-7-7 7 7 7-7" />
          </svg>
        </button>
      )}
    </>
  );
}
