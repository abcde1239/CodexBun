import { useCallback, useSyncExternalStore } from "react";
import {
  agentsConcurrencyLimits,
  isAgentsConcurrencyLimit,
  type AgentsConcurrencyPreference,
} from "@shared/settings/agentsConcurrency";

const changes = new EventTarget();
const keyFor = (workspacePath: string) => `codexBun.agentsConcurrency.v1:${workspacePath}`;
const inherit = () => "inherit" as const;

export function parseAgentsConcurrencyPreference(raw: string | null): AgentsConcurrencyPreference {
  return agentsConcurrencyLimits.find((limit) => String(limit) === raw) ?? "inherit";
}

export function readAgentsConcurrencyPreference(
  workspacePath: string,
): AgentsConcurrencyPreference {
  if (!workspacePath) return inherit();
  try {
    return parseAgentsConcurrencyPreference(window.localStorage.getItem(keyFor(workspacePath)));
  } catch {
    return inherit();
  }
}

export function saveAgentsConcurrencyPreference(
  workspacePath: string,
  value: AgentsConcurrencyPreference,
): boolean {
  if (!workspacePath || (value !== "inherit" && !isAgentsConcurrencyLimit(value))) return false;
  const key = keyFor(workspacePath);
  try {
    if (value === "inherit") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(value));
  } catch {
    return false;
  }
  changes.dispatchEvent(new Event(key));
  return true;
}

export function useAgentsConcurrencyPreference(workspacePath: string) {
  const read = useCallback(() => readAgentsConcurrencyPreference(workspacePath), [workspacePath]);
  const subscribe = useCallback(
    (notify: () => void) => {
      const key = keyFor(workspacePath);
      function storage(event: StorageEvent) {
        if (event.key === null || event.key === key) notify();
      }
      changes.addEventListener(key, notify);
      window.addEventListener("storage", storage);
      return () => {
        changes.removeEventListener(key, notify);
        window.removeEventListener("storage", storage);
      };
    },
    [workspacePath],
  );
  return useSyncExternalStore(subscribe, read, inherit);
}
