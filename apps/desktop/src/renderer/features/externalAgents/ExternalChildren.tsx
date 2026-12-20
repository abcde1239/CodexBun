import { useEffect, useState } from "react";
import type { AgentRow, AgentScope } from "@shared/conversation/externalAgents";
import { agentTask, changed } from "../../services/conversations/externalAgents";
import { AgentAvatar } from "../threads/components/activity/AgentAvatar";
import { externalAgentMessages } from "./locale";
import { useAgentSettings } from "./useAgents";

const { externalTask: messages } = externalAgentMessages;

export type ExternalTaskRoute = {
  scope: AgentScope;
  delegationId: string;
  name: string;
};

export function externalTaskStatus(row: AgentRow) {
  return row.cancelRequested && externalTaskPending(row)
    ? messages.stopUnconfirmed
    : messages.states[row.state];
}

export function externalTaskPending(row: AgentRow) {
  return row.state === "running" || row.state.startsWith("waiting") || row.state === "unknown";
}

export function useExternalRows(
  workspacePath: string,
  parentThreadId: string,
  active: boolean,
  visible: boolean,
  delegationId?: string,
) {
  const settings = useAgentSettings(active);
  const enabled = settings?.enabled;
  const profiles = settings?.profiles;
  const key = JSON.stringify([workspacePath, parentThreadId]);
  const [value, set] = useState<{ key: string; rows?: AgentRow[] }>();
  useEffect(() => {
    if (!enabled || !parentThreadId) {
      set(undefined);
      return;
    }
    let timer: number | undefined;
    let generation = 0;
    function refresh() {
      window.clearTimeout(timer);
      const id = ++generation;
      if (document.hidden) return;
      void agentTask({ workspacePath, parentThreadId, action: "list" }).then(
        ({ rows }) => {
          if (id !== generation) return;
          set({ key, rows });
          if (
            visible &&
            rows.some(
              (r) =>
                (!delegationId || r.delegationId === delegationId) &&
                r.state === "running" &&
                !r.canCheck,
            )
          )
            timer = window.setTimeout(refresh, 1500);
        },
        () => {
          if (id === generation) set({ key });
        },
      );
    }
    refresh();
    window.addEventListener(changed, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      generation++;
      window.clearTimeout(timer);
      window.removeEventListener(changed, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, profiles, key, workspacePath, parentThreadId, visible, delegationId]);
  const observation = enabled && value?.key === key ? value : undefined;
  return {
    settings,
    scope: { workspacePath, parentThreadId },
    rows: observation?.rows ?? [],
    phase:
      settings === null
        ? "error"
        : enabled === false
          ? "disabled"
          : !observation
            ? "loading"
            : observation.rows
              ? "ready"
              : "error",
  } as const;
}

export function ExternalChildren({
  scope,
  rows,
  onOpen,
}: ReturnType<typeof useExternalRows> & {
  onOpen?: (task: ExternalTaskRoute, opener: HTMLButtonElement) => void;
}) {
  return (
    <ul className="thread-summary-children">
      {rows.map((row) => (
        <li key={row.delegationId}>
          <button
            type="button"
            className="thread-summary-repo thread-summary-child"
            disabled={!onOpen}
            onClick={(event) =>
              onOpen?.(
                { scope, delegationId: row.delegationId, name: row.name },
                event.currentTarget,
              )
            }
          >
            <span className="thread-summary-child-label">
              <AgentAvatar id={row.profileId} />
              <bdi>{row.name}</bdi>
            </span>
            <span className="thread-summary-child-meta">A2A · {externalTaskStatus(row)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
