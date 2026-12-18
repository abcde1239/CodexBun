import { useEffect, useState } from "react";
import { useResourceRevision } from "@renderer/features/composer/hooks/useResourceRevision";
import { listComposerResources } from "@renderer/services/composer/composerResources";
import type { ResourcePresentation } from "@shared/resources/resourceLabels";

export function useSummarySourceIcons(workspacePath: string, enabled: boolean) {
  const revision = useResourceRevision();
  const key = JSON.stringify([workspacePath, revision]);
  const [result, setResult] = useState<{
    key: string;
    icons: ReadonlyMap<string, ResourcePresentation>;
  }>();
  const loaded = result?.key === key;

  useEffect(() => {
    if (!enabled || loaded) return;
    let active = true;
    void listComposerResources(workspacePath, "apps").then(
      ({ partial, references }) => {
        if (!active) return;
        const icons = new Map<string, ResourcePresentation>();
        const seen = new Set<string>();
        for (const ref of partial ? [] : (references ?? [])) {
          if (ref.kind !== "apps") continue;
          const name = ref.name.toLowerCase();
          if (seen.has(name)) icons.delete(name);
          else if (ref.presentation?.icon) icons.set(name, ref.presentation);
          seen.add(name);
        }
        setResult({ key, icons });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [enabled, key, loaded, workspacePath]);

  return loaded ? result.icons : undefined;
}
