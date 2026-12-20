import {
  createExternalAgentSessions,
  type BindExternalChildren,
  type ExternalAgentProfiles,
} from "../../../workspace/resources/externalAgentSessions.ts";
import type { DesktopRequests } from "./types.ts";

export function externalAgentRequests(
  workspace: { bindExternalChildren: BindExternalChildren },
  directory: string,
  signal: AbortSignal,
  profiles?: ExternalAgentProfiles,
) {
  const { settings, task } = createExternalAgentSessions(
    (path, parent, lease) => workspace.bindExternalChildren(path, parent, lease),
    directory,
    signal,
    profiles,
  );
  return {
    externalAgentSettings: settings,
    externalAgentTask: task,
  } satisfies Pick<DesktopRequests, "externalAgentSettings" | "externalAgentTask">;
}
