import type { CommandCard } from "@codexbun/mobile-protocol/chats";

import { presentationMessages } from "./messages.ts";

export const commandStatusLabels = presentationMessages.commandStatuses;

export type CommandStatus = keyof typeof commandStatusLabels;

export function commandStatus(
  item: Pick<CommandCard, "status" | "exitCode" | "output" | "final">,
  turnPending: boolean,
): CommandStatus {
  // The pinned engine reports a synthetic -1 for this exact process provisioning failure.
  if (
    item.final &&
    item.status === "failed" &&
    item.exitCode === -1 &&
    item.output.trim() ===
      "Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback"
  )
    return "notStarted";
  if (item.status === "declined") return "declined";
  if (item.status === "failed" || (item.exitCode !== null && item.exitCode !== 0)) return "failed";
  if (item.status === "inProgress") return turnPending && !item.final ? "running" : "unknown";
  return "completed";
}

export function commandPreview(command: string) {
  // App Server includes PowerShell's absolute executable path in Windows command lines.
  const script =
    /^(?:"(?:[^"\n]*[\\/])?(?:pwsh|powershell)\.exe"|(?:pwsh|powershell)(?:\.exe)?)\s+-Command\s+([\s\S]+)$/i.exec(
      command,
    )?.[1];
  return (
    script?.replace(/^(["'])([\s\S]*)\1$/, "$2") || command || presentationMessages.commandFallback
  );
}

export const collabLabels = presentationMessages.collaborationActions;

// Replies, user prompts and failed activities form their own rows. Other
// consecutive activities share one disclosure, in first-seen order.
export function groupAdjacent<T>(items: readonly T[], canGroup: (item: T) => boolean) {
  const groups: [T, ...T[]][] = [];
  let run: [T, ...T[]] | undefined;
  for (const item of items) {
    if (!canGroup(item)) {
      groups.push([item]);
      run = undefined;
    } else if (run) run.push(item);
    else {
      run = [item];
      groups.push(run);
    }
  }
  return groups;
}
