import { catalogReads, deferCatalogRead } from "../utils/catalogReads";
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { readWithTransportRetry } from "@renderer/services/conversations/readWithTransportRetry";
import { subscribeDesktopCatalog } from "@renderer/services/workspaces/desktopCatalog";
import { getProjectThreads } from "@renderer/services/workspaces/workspace";
import { workspaceError } from "../utils/workspaceError";

export function useExpandedProjectThreads(
  path: string,
  read: boolean | "preload" = true,
  active = false,
  foreground: WorkspaceThreads | null = null,
) {
  const [catalog, setCatalog] = useState<WorkspaceThreads | null>(null);
  const [error, setError] = useState("");
  const scope = useRef<{
    path: string;
    request: number;
    schedule: ReturnType<typeof catalogReads>;
    updated: number;
    loading: boolean;
  } | null>(null);

  const refresh = useCallback(() => {
    const owner = scope.current;
    if (!owner || owner.path !== path) return;
    const request = ++owner.request;
    owner.loading = true;
    const current = () => scope.current === owner && owner.request === request;
    return owner.schedule(async () => {
      if (!current()) return;
      await readWithTransportRetry(() => getProjectThreads(path), current).then(
        (value) => {
          if (!current()) return;
          owner.loading = false;
          owner.updated = Date.now();
          setCatalog(value);
          setError("");
        },
        (cause) => {
          if (current()) {
            owner.loading = false;
            setError(workspaceError("无法读取此项目的会话列表，请重试。", cause));
          }
        },
      );
    });
  }, [path]);

  const invalidate = useEffectEvent(() => {
    const owner = scope.current;
    if (!owner) return;
    owner.updated = 0;
    owner.loading = false;
    ++owner.request;
    if (read === true && !active) void refresh();
  });
  useLayoutEffect(() => {
    scope.current = { path, request: 0, schedule: catalogReads(), updated: 0, loading: false };
    setCatalog(null);
    setError("");
    const unsubscribe = subscribeDesktopCatalog(({ workspacePath }) => {
      if (workspacePath === path) invalidate();
    });
    // Keep the existing local pinned-row notification for older desktop hosts.
    const onPinnedRowChange = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail === path) invalidate();
    };
    window.addEventListener("codexbun-project-chats-changed", onPinnedRowChange);
    return () => {
      scope.current = null;
      unsubscribe();
      window.removeEventListener("codexbun-project-chats-changed", onPinnedRowChange);
    };
  }, [path]);

  useLayoutEffect(() => {
    const owner = scope.current;
    if (!owner) return;
    if (active) {
      ++owner.request;
      owner.loading = false;
      owner.updated = foreground ? Date.now() : 0;
      if (foreground) setCatalog(foreground);
      setError("");
    } else {
      const needsRefresh = () =>
        !owner.loading && (!owner.updated || Date.now() - owner.updated >= 60_000);
      if (!read || !needsRefresh()) return;
      if (read === "preload") {
        return deferCatalogRead(() => {
          if (scope.current === owner && needsRefresh()) void refresh();
        });
      }
      void refresh();
    }
  }, [active, foreground, path, read, refresh]);

  return { catalog, error, refresh };
}
