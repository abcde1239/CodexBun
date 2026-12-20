import { gitMessages as copy } from "../locale";
import { usePageVisible } from "@renderer/services/platform/usePageVisible";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitDiffSelection, GitWorktreeDiff, GitWorktreeStatus } from "@shared/git/gitWorktree";
import {
  getGitWorktreeDiff,
  getGitWorktreeStatus,
} from "@renderer/services/projectTools/gitWorktree";
import { useGitDiffPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import { workspaceError } from "@renderer/features/workspaces/utils/workspaceError";

function gitReadError(hint: string, cause: unknown) {
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  if (message.includes("Git was not found on the trusted executable path.")) {
    return copy.gitNotFound;
  }
  return workspaceError(hint, cause);
}
type Read<T> =
  | { phase: "loading" }
  | { phase: "ready"; value: T }
  | { phase: "error"; message: string };
type DiffRequest = {
  workspacePath: string;
  selection: GitDiffSelection;
  ignoreWhitespace: boolean;
};
type DiffResult = {
  request: DiffRequest;
  read: Exclude<Read<GitWorktreeDiff>, { phase: "loading" }>;
};

type PreloadedDiff = DiffRequest & {
  startedAt: number;
  read: Promise<GitWorktreeDiff | undefined>;
};
const preloadFreshForMs = 5_000;

// Changing the selection or display preference invalidates only the preview.
export function useGitWorktree(workspacePath: string, preloadFirstDiff = false, visible = true) {
  const { enabled: ignoreWhitespace } = useGitDiffPreference();
  const [status, setStatus] = useState<Read<GitWorktreeStatus>>({ phase: "loading" });
  const [selection, setSelection] = useState<GitDiffSelection | null>(null);
  const [result, setResult] = useState<DiffResult | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const pageVisible = usePageVisible();
  const started = useRef(false);
  const statusVersion = useRef(0);
  const statusReadAt = useRef<number>(null);
  const shown = useRef(false);
  const warmed = useRef<{ status: typeof status; ignoreWhitespace: boolean }>(null);
  const preloadedDiff = useRef<PreloadedDiff>(null);
  const preloadExpiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const request = useMemo(
    () => selection && { workspacePath, selection, ignoreWhitespace },
    [workspacePath, selection, ignoreWhitespace],
  );
  const detail = request && {
    ...request.selection,
    read: result?.request === request ? result.read : ({ phase: "loading" } as const),
  };

  const refresh = useCallback(async () => {
    const version = ++statusVersion.current;
    preloadedDiff.current = null;
    statusReadAt.current = null;
    setSelection(null);
    setResult(null);
    setRefreshing(true);
    setStatus((previous) => (previous.phase === "ready" ? previous : { phase: "loading" }));
    try {
      const value = await getGitWorktreeStatus(workspacePath);
      if (version === statusVersion.current) {
        statusReadAt.current = Date.now();
        setStatus({ phase: "ready", value });
      }
    } catch (cause) {
      if (version === statusVersion.current) {
        statusReadAt.current = Date.now();
        setStatus({ phase: "error", message: gitReadError(copy.readWorktreeFailed, cause) });
      }
    } finally {
      if (version === statusVersion.current) setRefreshing(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    return () => {
      started.current = false;
      shown.current = false;
      statusVersion.current++;
    };
  }, [refresh]);

  useEffect(() => {
    if (started.current || !pageVisible) return;
    const start = () => {
      started.current = true;
      void refresh();
    };
    if (visible) return start();
    // A speculative panel should not compete with the first transcript page.
    const timer = setTimeout(start, 350);
    return () => clearTimeout(timer);
  }, [refresh, visible, pageVisible]);

  useEffect(() => {
    if (!pageVisible || !visible || shown.current) return;
    shown.current = true;
    // An old speculative status is not the initial visible snapshot. After
    // the first open, tab switches keep the same explicit-refresh behavior.
    const since = statusReadAt.current;
    if (since !== null && Date.now() - since > preloadFreshForMs) void refresh();
  }, [refresh, visible, pageVisible]);

  useEffect(() => {
    if (!pageVisible || !preloadFirstDiff || status.phase !== "ready" || !status.value.isRepository)
      return;
    if (warmed.current?.status === status && warmed.current.ignoreWhitespace === ignoreWhitespace)
      return;
    warmed.current = { status, ignoreWhitespace };
    const entries = status.value.entries;
    const entry =
      entries.find(({ group }) => group === "staged") ??
      entries.find(({ group }) => group === "unstaged");
    if (!entry || entry.group === "untracked") return;
    const selection = { path: entry.path, group: entry.group };
    const cached: PreloadedDiff = {
      workspacePath,
      selection,
      ignoreWhitespace,
      startedAt: Date.now(),
      // A failed speculative read never changes the visible panel. A real
      // selection can still retry through the regular error-reporting path.
      read: getGitWorktreeDiff(workspacePath, selection, ignoreWhitespace).catch(() => undefined),
    };
    preloadedDiff.current = cached;
    preloadExpiry.current = setTimeout(() => {
      preloadedDiff.current = null;
    }, preloadFreshForMs + 1);
  }, [pageVisible, ignoreWhitespace, preloadFirstDiff, status, workspacePath]);
  useEffect(
    () => () => {
      clearTimeout(preloadExpiry.current);
      warmed.current = null;
      preloadedDiff.current = null;
    },
    [ignoreWhitespace, preloadFirstDiff, status, workspacePath],
  );

  useEffect(() => {
    if (!request) return;
    let active = true;
    void (async () => {
      try {
        const cached = preloadedDiff.current;
        const matches =
          cached &&
          cached.workspacePath === request.workspacePath &&
          cached.ignoreWhitespace === request.ignoreWhitespace &&
          cached.selection.group === request.selection.group &&
          cached.selection.path === request.selection.path &&
          Date.now() - cached.startedAt <= preloadFreshForMs;
        if (matches) preloadedDiff.current = null;
        const preloaded = matches ? await cached.read : undefined;
        if (!active) return;
        const value =
          preloaded ??
          (await getGitWorktreeDiff(
            request.workspacePath,
            request.selection,
            request.ignoreWhitespace,
          ));
        if (active) setResult({ request, read: { phase: "ready", value } });
      } catch (cause) {
        if (active)
          setResult({
            request,
            read: { phase: "error", message: gitReadError(copy.readDiffFailed, cause) },
          });
      }
    })();
    return () => {
      active = false;
    };
  }, [request]);

  function select(next: GitDiffSelection) {
    setSelection({ ...next });
  }
  function collapse() {
    setSelection(null);
    setResult(null);
  }
  return { status, detail, refresh, refreshing, select, collapse };
}
