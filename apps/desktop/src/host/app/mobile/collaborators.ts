import type { ChildTask } from "@shared/conversation/childThreadStatus.ts";
import type { AgentRow } from "@shared/conversation/externalAgents.ts";
import type { MobileCollaborator } from "@codexbun/mobile-protocol/chats";

function excerpt(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

export function projectCollaborators(
  external: readonly AgentRow[],
  children: readonly ChildTask[] = [],
): MobileCollaborator[] {
  const rows = [...children, ...external.slice(0, 24 - children.length)];
  return rows.map((row) => {
    const peer = "delegationId" in row ? row : undefined;
    const hidden = peer?.unverified || (peer?.recovered && !peer.historical);
    const task = hidden ? undefined : row.task;
    const answer =
      hidden || peer?.historical || row.state === "waiting-auth" ? undefined : row.result?.text;
    const evidence = "effects" in row ? row.effects : undefined;
    const effects =
      evidence && evidence.coverage !== "unavailable"
        ? { coverage: evidence.coverage, files: evidence.files, tools: evidence.tools }
        : undefined;
    return {
      source: peer ? "a2a" : "native",
      name: excerpt(row.name?.trim() ?? "", 120) || "Agent",
      state: hidden ? "unknown" : row.state,
      ...(effects && { effects }),
      ...(task && { task: excerpt(task, 512) }),
      ...(answer && { answer: excerpt(answer, 2048) }),
      ...(((answer && (row.result?.truncated || answer.length > 2048)) ||
        (task && task.length > 512)) && { partial: true }),
      ...(peer?.historical && { historical: true }),
      ...(peer?.cancelRequested && !peer.historical && !hidden && { cancelRequested: true }),
    };
  });
}
