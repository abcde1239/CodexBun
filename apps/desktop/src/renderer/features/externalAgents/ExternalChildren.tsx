import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { AgentRow, AgentScope } from "@shared/conversation/externalAgents";
import { agentTask, changed } from "../../services/conversations/externalAgents";
import { AgentAvatar } from "../threads/components/activity/AgentAvatar";
import "../threads/components/navigation/thread-summary.css";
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
  const detailKey = JSON.stringify(delegationId ?? null);
  const [value, set] = useState<{
    key: string;
    detailKey?: string;
    rows?: AgentRow[];
    failed?: true;
  }>();
  useLayoutEffect(() => {
    // Retain the same parent’s navigation while loading new details, not the old result.
    // Invalidate even for A → B → A before any intervening request resolves.
    set((prior) => (prior?.key === key ? { key, rows: prior.rows } : undefined));
  }, [key, detailKey]);
  const onPanelVisibility = useRef<((visible: boolean) => void) | undefined>(undefined);
  const panelIsVisible = useEffectEvent(() => visible);
  // Run before installing a new subscription, whose initial read already handles opening.
  useLayoutEffect(() => {
    onPanelVisibility.current?.(visible);
  }, [visible]);
  useLayoutEffect(() => {
    if (!enabled || !parentThreadId) {
      set(undefined);
      return;
    }
    let timer: number | undefined;
    let generation = 0;
    function refresh(event?: Event) {
      const target = (event as CustomEvent<AgentScope> | undefined)?.detail;
      if (
        target &&
        (target.workspacePath !== workspacePath || target.parentThreadId !== parentThreadId)
      )
        return;
      window.clearTimeout(timer);
      const id = ++generation;
      if (document.hidden) return;
      void agentTask({
        workspacePath,
        parentThreadId,
        action: "list",
        detailId: delegationId,
      }).then(
        ({ rows }) => {
          if (id !== generation) return;
          set({ key, detailKey, rows });
          if (
            panelIsVisible() &&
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
          if (id === generation)
            set((prior) => ({
              key,
              detailKey,
              failed: true,
              rows: prior?.key === key ? prior.rows : undefined,
            }));
        },
      );
    }
    onPanelVisibility.current = (open) => {
      if (open) refresh();
      else window.clearTimeout(timer);
    };
    refresh();
    window.addEventListener(changed, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      onPanelVisibility.current = undefined;
      generation++;
      window.clearTimeout(timer);
      window.removeEventListener(changed, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, profiles, key, detailKey, workspacePath, parentThreadId, delegationId]);
  const observation = enabled && value?.key === key ? value : undefined;
  return {
    settings,
    scope: { workspacePath, parentThreadId },
    rows: observation?.rows ?? [],
    detail:
      observation?.detailKey === detailKey && !observation.failed
        ? observation?.rows?.find((row) => row.delegationId === delegationId)
        : undefined,
    phase:
      settings === null
        ? "error"
        : enabled === false
          ? "disabled"
          : observation?.detailKey !== detailKey
            ? "loading"
            : !observation.failed && observation.rows
              ? "ready"
              : "error",
  } as const;
}

// Only relate records that the same scoped snapshot actually contains. An absent,
// foreign, or cyclic predecessor must not hide an otherwise readable result.
export function externalTaskGroups(rows: readonly AgentRow[]) {
  const byId = new Map(rows.map((row) => [row.delegationId, row]));
  function previous(row: AgentRow) {
    const prior = row.previousId && byId.get(row.previousId);
    return prior && prior.profileId === row.profileId ? prior : undefined;
  }
  const children = new Map<string, AgentRow[]>();
  const roots: AgentRow[] = [];
  for (const row of byId.values()) {
    const prior = previous(row);
    // Check a predecessor walk all the way to a root before making the edge visible.
    let cursor = prior;
    const seen = new Set([row.delegationId]);
    while (cursor && !seen.has(cursor.delegationId)) {
      seen.add(cursor.delegationId);
      cursor = previous(cursor);
    }
    if (!prior || cursor) roots.push(row);
    else {
      const siblings = children.get(prior.delegationId) ?? [];
      siblings.push(row);
      children.set(prior.delegationId, siblings);
    }
  }
  function walk(row: AgentRow, group: AgentRow[]) {
    group.push(row);
    for (const child of children.get(row.delegationId) ?? []) walk(child, group);
  }
  return roots.map((root) => {
    const group: AgentRow[] = [];
    walk(root, group);
    return group;
  });
}

export function ExternalTaskRows({
  groups,
  onSelect,
  selected,
  disabled,
  history = false,
}: {
  groups: readonly (readonly AgentRow[])[];
  onSelect?: (row: AgentRow, opener: HTMLButtonElement) => void;
  selected?: string;
  disabled?: boolean;
  history?: boolean;
}) {
  return (
    <ul className="thread-summary-children a2a-history-rows">
      {groups.flatMap((group) =>
        group.map((row, index) => {
          const snippet = history ? row.task?.trim() : undefined;
          return (
            <li key={row.delegationId}>
              <button
                type="button"
                className="thread-summary-repo thread-summary-child"
                aria-current={selected === row.delegationId ? "true" : undefined}
                disabled={disabled || !onSelect}
                onClick={(event) => onSelect?.(row, event.currentTarget)}
              >
                {(!history || snippet) && (
                  <span className="thread-summary-child-label">
                    {!history && <AgentAvatar id={row.profileId} />}
                    <bdi>{history ? snippet : row.name}</bdi>
                  </span>
                )}
                <span className="thread-summary-child-meta">
                  {history
                    ? messages.historyPosition(index + 1, group.length)
                    : group.length > 1
                      ? messages.historyStep(index + 1, group.length)
                      : "A2A"}
                  {" · "}
                  {externalTaskStatus(row)}
                </span>
              </button>
            </li>
          );
        }),
      )}
    </ul>
  );
}

export function ExternalChildren({
  scope,
  rows,
  onOpen,
}: ReturnType<typeof useExternalRows> & {
  onOpen?: (task: ExternalTaskRoute, opener: HTMLButtonElement) => void;
}) {
  return (
    <ExternalTaskRows
      groups={externalTaskGroups(rows)}
      onSelect={
        onOpen &&
        ((row, opener) => onOpen({ scope, delegationId: row.delegationId, name: row.name }, opener))
      }
    />
  );
}
