import type { TimelineLine as Line } from "@codexbun/mobile-protocol/chats";
import { RequestError } from "../../infrastructure/relay/request";
import { historyFreshness, type ChatCache } from "../../infrastructure/storage/chatCache";
import { refreshWhileVisible } from "../../shared/refreshWhileVisible";
import { outstandingPrompts, type ThreadDrafts } from "../composer/threadDrafts";
import { useEffect, useRef, useState } from "react";
import { projectsMessages } from "../../shared/messages/projects";
import type { RefObject, Dispatch, SetStateAction } from "react";
// Large strings (tool output and assistant text) need not be serialized on each poll.
function sameHistoryRow(left: Line, right: Line) {
  if (left.id !== right.id || left.role !== right.role || left.text !== right.text) return false;
  const a = Object.entries(left),
    b = Object.keys(right);
  return (
    a.length === b.length &&
    a.every(([key, value]) => {
      const next = Reflect.get(right, key);
      return (
        value === next ||
        (typeof value === "object" &&
          typeof next === "object" &&
          JSON.stringify(value) === JSON.stringify(next))
      );
    })
  );
}
type Session = ReturnType<ThreadDrafts["thread"]>;
export function useHistorySync({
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
  canPoll,
}: {
  cache: ChatCache;
  id: string;
  projectId: string;
  session: Session;
  active: boolean;
  visible: boolean;
  connected: boolean;
  refresh: number;
  syncRevision: number;
  atEnd: RefObject<boolean>;
  mounted: RefObject<boolean>;
  pauseFollowing: () => void;
  say: (text: string) => void;
  history: Dispatch<SetStateAction<Line[]>>;
  setOptions: Dispatch<SetStateAction<NonNullable<ReturnType<ChatCache["preferences"]["get"]>>>>;
  setSessionPermission: (mode: ReturnType<ChatCache["cachedPermission"]>) => void;
  setHistoryState: (phase: "ready" | "error") => void;
  setAccessLost: (lost: boolean) => void;
  canPoll: boolean;
}) {
  const [sessionModel, setSessionModel] = useState(() => cache.cachedModel(id));
  const [before, setBefore] = useState(() => cache.cachedBefore(id));
  const [refreshing, setRefreshing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const historyVersion = useRef(0);
  const older = useRef<Line[]>(cache.cachedHistory(id) ?? []);
  const paged = useRef(false);
  const paging = useRef(false);
  const canPollHistory = useRef(false);
  canPollHistory.current = canPoll;
  const lastHistoryRevision = useRef(0);
  const lastSyncRevision = useRef(0);
  const lastHistoryConnection = useRef(connected);
  useEffect(() => {
    if (!active || !visible) {
      setRefreshing(false);
      return;
    }
    let live = true;
    historyVersion.current++;
    paging.current = false;
    setLoadingOlder(false);
    const force =
      lastHistoryRevision.current !== refresh || (connected && !lastHistoryConnection.current);
    lastHistoryConnection.current = connected;
    const reconcileTurn = lastSyncRevision.current !== syncRevision;
    setRefreshing(lastHistoryRevision.current !== refresh);
    lastHistoryRevision.current = refresh;
    async function sync(initial: boolean) {
      const version = historyVersion.current;
      try {
        const lines = await cache.readThread(
          projectId,
          id,
          initial && !force ? historyFreshness : 0,
          initial && reconcileTurn,
        );
        if (
          live &&
          version === historyVersion.current &&
          (initial || (canPollHistory.current && atEnd.current))
        ) {
          lastSyncRevision.current = syncRevision;
          // Only retain pages when the authoritative suffix overlaps a stable row.
          const anchor = lines[0]?.id;
          const offset =
            paged.current && anchor && cache.cachedBefore(id)
              ? older.current.findIndex((row) => row.id === anchor)
              : -1;
          const prefix = offset > 0 ? older.current.slice(0, offset) : [];
          if (!prefix.length) setBefore(cache.cachedBefore(id));
          const merged = prefix.length ? [...prefix, ...lines] : lines;
          older.current = merged;
          paged.current = prefix.length > 0;
          setSessionPermission(cache.cachedPermission(id));
          const model = cache.cachedModel(id);
          setSessionModel((previous) =>
            previous?.model === model?.model && previous?.effort === model?.effort
              ? previous
              : model,
          );
          const confirmed = cache.reconcileSelection(id, model);
          if (confirmed) setOptions((previous) => (previous === confirmed ? {} : previous));
          history((previous) =>
            previous === merged ||
            (previous.length === merged.length &&
              previous.every((row, i) => row === merged[i] || sameHistoryRow(row, merged[i])))
              ? previous
              : merged,
          );
          const lastUserIndex = lines.map((line) => line.role).lastIndexOf("user");
          const turn = lines.slice(lastUserIndex + 1);
          const reply = turn
            .filter((line) => line.role === "assistant")
            .map((line) => line.text)
            .join("\n");
          const commandIds = new Set(turn.flatMap((l) => (l.role === "command" ? [l.id] : [])));
          session.update((state) => {
            const previous = state.progress;
            const keepProgress =
              previous?.status !== "completed" ||
              (previous.timeline?.length
                ? !previous.timeline.every((row) =>
                    turn.some((l) => l.id === row.id && l.text === row.text),
                  )
                : (!!previous.reply && reply !== previous.reply) ||
                  !(previous.commands ?? []).every((c) => commandIds.has(c.id)));
            const inFlight = state.send?.phase === "unknown" || state.send?.phase === "dispatching";
            const prompts =
              inFlight || outstandingPrompts(state.prompts, lines).length ? state.prompts : [];
            return keepProgress && prompts.length === state.prompts.length
              ? state
              : {
                  ...state,
                  prompts,
                  progress: keepProgress ? previous : null,
                };
          });
          setHistoryState("ready");
          setAccessLost(false);
        }
      } catch (e) {
        if (live && e instanceof RequestError && [401, 403, 404].includes(e.status)) {
          historyVersion.current++;
          paging.current = false;
          setLoadingOlder(false);
          older.current = [];
          history([]);
          setBefore(undefined);
          setSessionPermission(undefined);
          setSessionModel(undefined);
          setAccessLost(true);
        }
        if (live) setHistoryState("error");
        throw e;
      } finally {
        if (initial && live) setRefreshing(false);
      }
    }
    const stop = refreshWhileVisible(sync, 30000, () => canPollHistory.current && atEnd.current);
    return () => {
      live = false;
      historyVersion.current++;
      stop();
    };
  }, [active, visible, cache, id, projectId, refresh, atEnd, session, syncRevision, connected]);
  async function loadOlder() {
    if (!before || paging.current || !active || !visible) return;
    paging.current = true;
    const version = ++historyVersion.current;
    setLoadingOlder(true);
    try {
      const page = await cache.olderHistory(id, before);
      if (!mounted.current || version !== historyVersion.current) return;
      pauseFollowing();
      paged.current = true;
      const seen = new Set(older.current.map((row) => row.id).filter(Boolean));
      older.current = [
        ...page.lines.filter((row) => !row.id || !seen.has(row.id)),
        ...older.current,
      ];
      history(older.current);
      setBefore(page.before);
    } catch {
      if (mounted.current && version === historyVersion.current)
        say(projectsMessages.earlierMessagesFailed);
    } finally {
      if (mounted.current && version === historyVersion.current) {
        paging.current = false;
        setLoadingOlder(false);
      }
    }
  }
  return { sessionModel, before, loadingOlder, loadOlder, refreshing };
}
