import { onWorktreeChange } from "@renderer/services/projectTools/worktreeChanges";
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
export function useGitWorktree(
  workspacePath: string,
  preloadFirstDiff = false,
  visible = true,
  writing = false,
) {
  const { enabled: ignoreWhitespace } = useGitDiffPreference();
  const [status, setStatus] = useState<Read<GitWorktreeStatus>>({ phase: "loading" });
  const [selection, setSelection] = useState<GitDiffSelection | null>(null);
  const [result, setResult] = useState<DiffResult | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const pageVisible = usePageVisible();
  const started = useRef(false);
  const statusVersion = useRef(0);
  const statusReadAt = useRef<number>(null);
  const reading = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const warmed = useRef<{ status: typeof status; ignoreWhitespace: boolean }>(null);
  const preloadedDiff = useRef<PreloadedDiff>(null);
  const preloadExpiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const request = useMemo(
    () => selection && { workspacePath, selection, ignoreWhitespace },
    [workspacePath, selection, ignoreWhitespace],
  );
  // A retained patch is for reading only, never a source of a write ticket.
  const retained =
    request &&
    result?.read.phase === "ready" &&
    request.workspacePath === result.request.workspacePath &&
    request.ignoreWhitespace === result.request.ignoreWhitespace &&
    request.selection.path === result.request.selection.path &&
    request.selection.group === result.request.selection.group;
  const stale = refreshing || dirty || !!refreshError;
  const detail = request && {
    ...request.selection,
    stale: stale || result?.request !== request,
    read:
      result && (result.request === request || retained)
        ? result.read
        : ({ phase: "loading" } as const),
  };

  const refresh = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    setDirty(false);
    setRefreshError("");
    const version = ++statusVersion.current;
    preloadedDiff.current = null;
    statusReadAt.current = null;
    setRefreshing(true);
    setStatus((previous) => (previous.phase === "ready" ? previous : { phase: "loading" }));
    try {
      const value = await getGitWorktreeStatus(workspacePath);
      if (version === statusVersion.current) {
        statusReadAt.current = Date.now();
        setStatus({ phase: "ready", value });
        // A new selection identity revalidates the patch even for an unchanged M flag.
        setSelection((previous) =>
          previous &&
          value.isRepository &&
          value.entries.some(
            (entry) => entry.group === previous.group && entry.path === previous.path,
          )
            ? { ...previous }
            : null,
        );
      }
    } catch (cause) {
      if (version === statusVersion.current) {
        statusReadAt.current = Date.now();
        const message = gitReadError(copy.readWorktreeFailed, cause);
        setRefreshError(message);
        setStatus((previous) =>
          previous.phase === "ready" ? previous : { phase: "error", message },
        );
      }
    } finally {
      if (version === statusVersion.current) {
        reading.current = false;
        setRefreshing(false);
      }
    }
  }, [workspacePath]);

  useEffect(() => {
    return () => {
      started.current = false;
      reading.current = false;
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

  useEffect(
    () =>
      onWorktreeChange((path) => {
        if (path === workspacePath && started.current) setDirty(true);
      }),
    [workspacePath],
  );

  useEffect(() => {
    if (!pageVisible || !visible) return;
    const checkAge = () => {
      const since = statusReadAt.current;
      if (since !== null && Date.now() - since > preloadFreshForMs) setDirty(true);
    };
    checkAge();
    window.addEventListener("focus", checkAge);
    return () => window.removeEventListener("focus", checkAge);
  }, [visible, pageVisible]);

  useEffect(() => {
    if (writing || !dirty || !visible || !pageVisible || refreshing) return;
    const timer = setTimeout(() => void refresh(), 150);
    return () => clearTimeout(timer);
  }, [dirty, visible, pageVisible, refreshing, refresh, writing]);

  useEffect(() => {
    if (
      stale ||
      !pageVisible ||
      !preloadFirstDiff ||
      status.phase !== "ready" ||
      !status.value.isRepository
    )
      return;
    if (warmed.current?.status === status && warmed.current.ignoreWhitespace === ignoreWhitespace)
      return;
    warmed.current = { status, ignoreWhitespace };
    if (selection) return;
    const entries = status.value.entries;
    const entry =
      entries.find(({ group }) => group === "staged") ??
      entries.find(({ group }) => group === "unstaged");
    if (!entry || entry.group === "untracked") return;
    const first = { path: entry.path, group: entry.group };
    const cached: PreloadedDiff = {
      workspacePath,
      selection: first,
      ignoreWhitespace,
      startedAt: Date.now(),
      // A failed speculative read never changes the visible panel. A real
      // selection can still retry through the regular error-reporting path.
      read: getGitWorktreeDiff(workspacePath, first, ignoreWhitespace).catch(() => undefined),
    };
    preloadedDiff.current = cached;
    preloadExpiry.current = setTimeout(() => {
      preloadedDiff.current = null;
    }, preloadFreshForMs + 1);
  }, [selection, stale, pageVisible, ignoreWhitespace, preloadFirstDiff, status, workspacePath]);
  useEffect(
    () => () => {
      clearTimeout(preloadExpiry.current);
      warmed.current = null;
      preloadedDiff.current = null;
    },
    [ignoreWhitespace, preloadFirstDiff, status, workspacePath],
  );

  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    if (stale || !visible || !pageVisible || result?.request === request) return;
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
  }, [request, stale, visible, pageVisible, result]);

  function select(next: GitDiffSelection) {
    setSelection({ ...next });
  }
  function collapse() {
    setSelection(null);
    setResult(null);
  }
  return { status, detail, refresh, refreshing, stale, refreshError, select, collapse };
}
