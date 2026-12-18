import { catalogReads, deferCatalogRead } from "../utils/catalogReads";
import { readWithTransportRetry } from "@renderer/services/conversations/readWithTransportRetry";
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { RouteHistory, ThreadRoute, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import {
  activateWorkspaceThread,
  getWorkspaceThreadSnapshot,
  listWorkspaceThreads,
} from "@renderer/services/workspaces/workspace";
import { workspaceError } from "../utils/workspaceError";
import { subscribeDesktopCatalog } from "@renderer/services/workspaces/desktopCatalog";

export type SidebarThreadPreview = readonly Pick<
  WorkspaceThreads["threads"][number],
  "id" | "title"
>[];

type Scope = {
  schedule: ReturnType<typeof catalogReads>;
  path: string;
  request: number;
  activating: boolean;
  paused: boolean;
  activeId?: string | null;
  catalogScope?: string;
  reconciled: boolean;
  reconcilePending: boolean;
  catalogDirty: boolean;
};

export function useWorkspaceThreads(
  path: string | undefined,
  readPreview = true,
  selectedLocalThreadId?: string | null,
  localRows?: WorkspaceThreads["threads"],
  confirmedRoute?: ThreadRoute,
  folderPickerOpen = false,
) {
  const [result, setResult] = useState<{ path: string; catalog: WorkspaceThreads } | null>(null);
  const navigation = result?.path === path ? (result?.catalog ?? null) : (confirmedRoute ?? null);
  const [history, setHistory] = useState<{
    path: string;
    threadId: string;
    value: RouteHistory | null;
  }>();
  const [catalogs] = useState(() => new Map<string, { catalog: WorkspaceThreads; time: number }>());
  const remember = useCallback(
    (path: string, catalog: WorkspaceThreads) => {
      catalogs.delete(path);
      catalogs.set(path, { catalog, time: performance.now() });
      if (catalogs.size > 12) catalogs.delete(catalogs.keys().next().value!);
    },
    [catalogs],
  );
  const localCatalog = useEffectEvent((): WorkspaceThreads | null => {
    if (readPreview || selectedLocalThreadId === undefined || !localRows) return null;
    if (
      selectedLocalThreadId !== null &&
      !localRows.some((row) => row.id === selectedLocalThreadId)
    )
      return null;
    return { activeThreadId: selectedLocalThreadId, threads: localRows };
  });
  const [preview, setPreview] = useState<{ path: string; rows: SidebarThreadPreview } | null>(null);
  const [navigationError, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  // Remount Chat only for an explicit switch, not when the first send gains an engine ID.
  const [selectionVersion, setSelectionVersion] = useState(0);
  const scope = useRef<Scope | null>(null);
  const projectSelection = useRef(folderPickerOpen);

  const readThreads = useCallback(
    async (background: boolean, repair = false) => {
      const owner = scope.current;
      if (!owner || owner.path !== path || owner.activating || owner.paused) return;
      const request = ++owner.request;
      const read = async () => {
        if (scope.current !== owner || request !== owner.request || owner.activating) return;
        try {
          const value = await readWithTransportRetry(
            () =>
              repair ? listWorkspaceThreads(owner.path, true) : listWorkspaceThreads(owner.path),
            () => scope.current === owner && request === owner.request && !owner.activating,
          );
          if (scope.current !== owner || request !== owner.request) return;
          const before = owner.activeId;
          owner.activeId = value.activeThreadId;
          if (
            before &&
            (before !== value.activeThreadId || owner.catalogScope !== value.catalogScope)
          )
            setHistory(
              value.activeThreadId
                ? { path: owner.path, threadId: value.activeThreadId, value: null }
                : undefined,
            );
          owner.catalogScope = value.catalogScope;
          owner.reconciled = true;
          owner.reconcilePending = false;
          if (readPreview) remember(owner.path, value);
          setResult({ path: owner.path, catalog: value });
          setPreview(null);
          setError("");
        } catch (cause) {
          if (scope.current === owner && request === owner.request)
            setError(workspaceError("无法读取此项目的对话列表，请重试。", cause));
        }
      };
      return background ? owner.schedule(read) : read();
    },
    [path, readPreview, remember],
  );
  const refresh = useCallback(() => readThreads(false, true), [readThreads]);

  useLayoutEffect(() => {
    projectSelection.current = folderPickerOpen;
    const owner = scope.current;
    if (!owner || owner.path !== path || owner.paused === folderPickerOpen) return;
    owner.paused = folderPickerOpen;
    if (folderPickerOpen) {
      // The native picker can return focus before the host has confirmed its route.
      // Keep the displayed list and invalidate both preview and authoritative reads.
      ++owner.request;
    } else if (owner.activating) {
      owner.catalogDirty = true;
    } else {
      // Do not wait for a superseded RPC to finish before restoring the current list.
      void readThreads(false);
    }
  }, [path, readThreads, folderPickerOpen]);

  const readConfirmedRoute = useEffectEvent(() => confirmedRoute);
  useLayoutEffect(
    () =>
      subscribeDesktopCatalog(({ workspacePath }) => {
        catalogs.delete(workspacePath);
      }),
    [catalogs],
  );

  useLayoutEffect(() => {
    function revalidate() {
      catalogs.clear();
      if (scope.current?.activating) scope.current.catalogDirty = true;
      else void readThreads(true);
    }
    window.addEventListener("focus", revalidate);
    return () => window.removeEventListener("focus", revalidate);
  }, [catalogs, readThreads]);

  useLayoutEffect(() => {
    // Each visit owns its requests, including when returning from B to A.
    const owner: Scope | null = path
      ? {
          schedule: catalogReads(),
          path,
          request: 0,
          activating: false,
          paused: projectSelection.current,
          reconciled: false,
          reconcilePending: false,
          catalogDirty: false,
        }
      : null;
    scope.current = owner;
    const unsubscribe = subscribeDesktopCatalog(({ workspacePath }) => {
      if (
        !owner ||
        (workspacePath !== owner.path &&
          !(workspacePath === "local-chat:" && owner.path.startsWith("local-chat:")))
      )
        return;
      if (owner.activating) owner.catalogDirty = true;
      else void readThreads(true);
    });
    const local = owner && localCatalog();
    const confirmed = owner && readConfirmedRoute();
    const cached = owner && catalogs.get(owner.path);
    const fresh =
      cached &&
      performance.now() - cached.time < 20_000 &&
      cached.catalog.catalogScope === confirmed?.catalogScope
        ? cached.catalog
        : undefined;
    if (owner && confirmed) {
      const { routeHistory, ...catalog } = confirmed;
      owner.activeId = catalog.activeThreadId;
      owner.catalogScope = catalog.catalogScope;
      if (fresh) {
        const confirmedRows = new Map(catalog.threads.map((row) => [row.id, row]));
        const archived = new Set(catalog.archivedThreads?.map((row) => row.id));
        const rows = fresh.threads
          .filter((row) => !archived.has(row.id))
          .map((row) => {
            const replacement = confirmedRows.get(row.id);
            confirmedRows.delete(row.id);
            return replacement ?? row;
          });
        catalog.threads = [...rows, ...confirmedRows.values()];
      }
      setResult({ path: owner.path, catalog });
      setHistory(
        catalog.activeThreadId && routeHistory !== undefined
          ? { path: owner.path, threadId: catalog.activeThreadId, value: routeHistory }
          : undefined,
      );
    } else {
      if (owner) owner.activeId = local?.activeThreadId;
      setResult(local && owner ? { path: owner.path, catalog: local } : null);
      setHistory(undefined);
    }
    setPreview(null);
    setError("");
    setSwitching(false);
    let cancelReconciliation: (() => void) | undefined;
    if (!local && !confirmed) {
      void readThreads(true);
    } else if (owner && confirmed && !fresh) {
      // The selected route is already safe to render. Discovery only fills in
      // the remaining sidebar rows and can yield to the first paint.
      owner.reconcilePending = true;
      const request = owner.request;
      cancelReconciliation = deferCatalogRead(() => {
        if (scope.current === owner && owner.request === request) void readThreads(true);
      });
    }
    if (owner && !owner.paused && readPreview && !confirmed) {
      const request = owner.request;
      void getWorkspaceThreadSnapshot(owner.path).then((value) => {
        if (
          scope.current !== owner ||
          owner.request !== request ||
          owner.reconciled ||
          !value?.threads?.length
        )
          return;
        // Only sidebar labels cross this boundary, never selection or archive state.
        setPreview({
          path: owner.path,
          rows: value.threads.map(({ id, title }) => ({ id, title })),
        });
      });
    }
    return () => {
      cancelReconciliation?.();
      unsubscribe();
      scope.current = null;
    };
  }, [catalogs, path, readPreview, readThreads]);

  const activeId = navigation?.activeThreadId;
  const activate = useCallback(
    async (id: string | null, confirmEmpty = false, reportError = true) => {
      const owner = scope.current;
      if (
        !owner ||
        owner.path !== path ||
        owner.activating ||
        activeId === undefined ||
        (id === activeId && !(id === null && confirmEmpty))
      )
        return false;
      owner.activating = true;
      if (owner.reconcilePending) owner.catalogDirty = true;
      ++owner.request; // An older list read must not undo this selection.
      setSwitching(true);
      try {
        const { routeHistory, ...value } = await activateWorkspaceThread({
          workspacePath: owner.path,
          threadId: id,
        });
        if (scope.current !== owner) return false;
        if (value.activeThreadId !== id)
          throw new Error("Host did not confirm the requested selection");
        owner.activeId = id;
        setResult({ path: owner.path, catalog: value });
        setHistory(
          id && routeHistory !== undefined
            ? { path: owner.path, threadId: id, value: owner.catalogDirty ? null : routeHistory }
            : undefined,
        );
        setError("");
        setSelectionVersion((n) => n + 1);
        return true;
      } catch (cause) {
        if (scope.current === owner && reportError)
          setError(workspaceError("切换对话失败，请刷新列表后重试。", cause));
        return false;
      } finally {
        if (scope.current === owner) {
          owner.activating = false;
          setSwitching(false);
          if (owner.catalogDirty) {
            owner.catalogDirty = false;
            void readThreads(true);
          }
        }
      }
    },
    [activeId, path, readThreads],
  );

  return {
    navigation,
    routeHistory:
      result?.path !== path
        ? confirmedRoute?.routeHistory
        : history?.path === path && history?.threadId === navigation?.activeThreadId
          ? history?.value
          : undefined,
    sidebarThreadPreview: readPreview && preview && preview.path === path ? preview.rows : null,
    navigationError,
    activate,
    refresh,
    switching,
    selectionVersion,
  };
}
