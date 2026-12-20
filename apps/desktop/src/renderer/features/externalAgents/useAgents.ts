import { useState, useEffect } from "react";
import type { ExternalSettings } from "@shared/conversation/externalAgents";
import { readAgentSettings, configured } from "../../services/conversations/externalAgents";
export function useAgents(active = true) {
  return useAgentSettings(active) ?? undefined;
}

// undefined: unresolved or inactive; null: the settings request failed.
export function useAgentSettings(active: boolean) {
  const [data, set] = useState<ExternalSettings | null>();
  useEffect(() => {
    if (!active) return;
    let generation = 0;
    const refresh = () => {
      const id = ++generation;
      void readAgentSettings().then(
        (value) => {
          if (id === generation) set(value);
        },
        () => {
          if (id === generation) set(null);
        },
      );
    };
    const update = (event: Event) => {
      generation++;
      set((event as CustomEvent<ExternalSettings>).detail);
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(configured, update);
    return () => {
      generation++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(configured, update);
    };
  }, [active]);
  return active ? data : undefined;
}
