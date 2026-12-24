import {
  createExternalAgentSessions,
  type BindExternalChildren,
  type ExternalAgentProfiles,
} from "../../../workspace/resources/externalAgentSessions.ts";
import { createAgentProfiles } from "../../../workspace/resources/agentProfiles.ts";
import { externalAgentTool } from "../../../workspace/resources/externalAgentTool.ts";
import type { windowApprovals } from "../../../workspace/turns/windowApprovals.ts";
import type { AgentScope } from "@shared/conversation/externalAgents.ts";
import type { DesktopRequests } from "./types.ts";

export function externalAgentRequests(
  workspace: { bindExternalChildren: BindExternalChildren },
  directory: string,
  signal: AbortSignal,
  profiles: ExternalAgentProfiles = createAgentProfiles(directory),
  changed?: (scope: AgentScope) => void,
  outcome?: Parameters<typeof createExternalAgentSessions>[5],
) {
  const { settings, task, settlement, operation, peek } = createExternalAgentSessions(
    (path, parent, lease) => workspace.bindExternalChildren(path, parent, lease),
    directory,
    signal,
    profiles,
    changed,
    outcome,
  );
  const requests = {
    externalAgentSettings: settings,
    externalAgentTask: (req) => task(req),
  } satisfies Pick<DesktopRequests, "externalAgentSettings" | "externalAgentTask">;
  return {
    ...requests,
    peek,
    forProject(this: void, workspacePath: string, ask: ReturnType<typeof windowApprovals>["ask"]) {
      try {
        const config = profiles.read();
        if (!config.enabled || !config.profiles.length || signal.aborted) return;
      } catch {
        // Invalid optional settings must not prevent an ordinary conversation from opening.
        return;
      }
      return externalAgentTool(
        { settings, task, settlement, operation, ask, changed: (scope) => changed?.(scope) },
        workspacePath,
      );
    },
  };
}
