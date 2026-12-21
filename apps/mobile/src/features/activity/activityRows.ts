import {
  activityStates,
  type ChatActivity,
  type ChatProject,
} from "@codexbun/mobile-protocol/chats";
export type ActivityRow = ChatActivity & { project: string; projectName: string };
export function activityGroup(status: ChatActivity["status"]) {
  return status === "approval" || status === "question" ? 0 : status === "running" ? 1 : 2;
}
export function activityRows(projects: ChatProject[]) {
  const rows = new Map<string, ActivityRow>();
  for (const project of projects) {
    if (!Array.isArray(project.activities)) continue;
    for (const row of project.activities) {
      if (
        !row ||
        typeof row.id !== "string" ||
        !/^[a-f0-9-]{36}$/i.test(row.id) ||
        typeof row.name !== "string" ||
        !activityStates.includes(row.status) ||
        !Number.isSafeInteger(row.at)
      )
        continue;
      const key = project.id + ":" + row.id;
      if ((rows.get(key)?.at ?? -1) >= row.at) continue;
      rows.set(key, { ...row, project: project.id, projectName: project.name });
    }
  }
  return [...rows.values()].sort(
    (a, b) => activityGroup(a.status) - activityGroup(b.status) || b.at - a.at,
  );
}
