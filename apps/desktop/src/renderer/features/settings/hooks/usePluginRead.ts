import { useCallback, useEffect, useRef, useState } from "react";
import { useResourceRevision } from "@renderer/features/composer/hooks/useResourceRevision";
import { resourceRevision } from "@renderer/services/composer/resourceEvents";
import type { ResourceGroup } from "@shared/resources/resourceManagement";
import {
  listManagedResources,
  managedCatalogKey,
  peekManagedResources,
} from "@renderer/services/composer/managedResources";

export function useManagedCatalog(
  group: ResourceGroup | null,
  workspace: string | undefined,
  refresh: number,
  options?: { enabled?: boolean; retainDisplay?: boolean },
) {
  const scope = group === "skills" ? workspace : undefined;
  const result = usePluginRead(
    group ? managedCatalogKey(group, scope) : null,
    refresh,
    () => (group ? peekManagedResources(group, scope) : undefined),
    useCallback((force: boolean) => listManagedResources(group!, scope, force), [group, scope]),
    options,
  );
  return { ...result, catalog: result.value };
}

export function usePluginRead<T>(
  key: string | null,
  refresh: number,
  peek: () => { value: T; stale: boolean } | undefined,
  read: (force: boolean) => Promise<T>,
  { enabled = true, retainDisplay = false } = {},
) {
  const revision = useResourceRevision();
  const [result, setResult] = useState<{
    key: string;
    revision: number;
    refresh: number;
    value?: T;
    error?: boolean;
  }>();
  const consumedRefresh = useRef(refresh);
  const saved = key === null ? undefined : peek();
  const settled = result?.key === key && result.revision === revision ? result : undefined;
  const upcomingForce = consumedRefresh.current !== refresh;
  const display = retainDisplay && result?.key === key ? result?.value : undefined;
  useEffect(() => {
    if (key === null || !enabled) return;
    let active = true;
    const force = consumedRefresh.current !== refresh;
    consumedRefresh.current = refresh;
    void read(force).then(
      (value) => {
        if (!active || resourceRevision() !== revision) return;
        setResult({ key, revision, refresh, value });
      },
      () => {
        if (!active || resourceRevision() !== revision) return;
        setResult((current) => ({
          key,
          revision,
          refresh,
          error: true,
          ...(current?.key === key &&
            (retainDisplay || current.revision === revision) &&
            current.value !== undefined && { value: current.value }),
        }));
      },
    );
    return () => {
      active = false;
    };
  }, [key, revision, refresh, read, enabled, retainDisplay]);
  const error = settled?.refresh === refresh && settled.error === true;
  const loading =
    key !== null &&
    (settled ? settled.refresh !== refresh : upcomingForce || saved?.stale !== false);
  return {
    revision,
    value: settled?.value ?? saved?.value ?? display,
    error,
    loading,
    fresh: key !== null && !loading && !error,
  };
}
