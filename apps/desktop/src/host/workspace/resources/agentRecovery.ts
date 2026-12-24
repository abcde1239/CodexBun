import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceUtf8Atomically } from "../../platform/storage/snapshotFile.ts";

export type AgentHandle = {
  scope: string;
  profileId: string;
  delegationId: string;
  previousId?: string;
  taskId: string;
  contextId?: string;
};
export function scopeHash(key: string) {
  return createHash("sha256").update(key).digest("hex");
}
// Local opaque handles only. Recovery never stores the prompt, answer, credential or project path.
export function recoveryJournal(directory: string) {
  const path = join(directory, "external-handles.v1.json");
  function read(): AgentHandle[] {
    try {
      // Existing journals have a record limit but no byte limit.
      const data: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(data)) return [];
      return data
        .slice(-256)
        .filter(
          (r): r is AgentHandle =>
            r &&
            typeof r.scope === "string" &&
            typeof r.profileId === "string" &&
            /^a2a:[a-f0-9-]{36}$/.test(r.delegationId) &&
            (r.previousId === undefined ||
              (typeof r.previousId === "string" &&
                /^a2a:[a-f0-9-]{36}$/.test(r.previousId) &&
                r.previousId !== r.delegationId)) &&
            typeof r.taskId === "string" &&
            r.taskId.length > 0 &&
            r.taskId.length <= 512 &&
            (r.contextId === undefined ||
              (typeof r.contextId === "string" && r.contextId.length <= 512)),
        );
    } catch {
      return [];
    }
  }
  function change(remove: (r: AgentHandle) => boolean, add?: AgentHandle) {
    const records = read().filter((r) => !remove(r));
    if (add) records.push(add);
    replaceUtf8Atomically(path, JSON.stringify(records.slice(-256)));
  }
  return { read, change };
}
