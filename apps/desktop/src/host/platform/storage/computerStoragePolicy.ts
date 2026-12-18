import type {
  ComputerStorageEntry,
  ComputerStorageInventory,
  ComputerStoragePolicy,
} from "../../../shared/computer/computerStorage.ts";
import { MiB, type FileRecord, type State } from "./computerStorageManifest.ts";
const day = 86_400_000;
export function summarizeInventory(
  status: ComputerStorageInventory["status"],
  entries: ComputerStorageEntry[],
  policy: ComputerStoragePolicy,
): ComputerStorageInventory {
  const componentBytes = entries.reduce(
    (sum, entry) => sum + (entry.kind === "component" ? entry.bytes : 0),
    0,
  );
  return {
    status,
    entries,
    policy,
    componentBytes,
    overBudget: componentBytes > policy.budgetMiB * MiB,
    totalBytes: entries.reduce((sum, row) => sum + row.bytes, 0),
    reclaimableBytes: entries.reduce(
      (sum, row) => sum + (!row.protection && row.kind !== "diagnostic" ? row.bytes : 0),
      0,
    ),
  };
}

export function evictionPlan(value: State, versions: ReadonlyMap<string, string>, now: number) {
  const components = value.records.filter((record) => record.kind === "component");
  const isObsolete = (record: FileRecord) => {
    const current = versions.get(record.family!);
    return current !== undefined && current !== record.key;
  };
  const expired = (record: FileRecord) => record.lastUsedAt <= now - value.policy.unusedDays * day;
  const priority = (record: FileRecord) => (isObsolete(record) ? 0 : expired(record) ? 1 : 2);
  components.sort((a, b) => priority(a) - priority(b) || a.lastUsedAt - b.lastUsedAt);
  return { components, required: (record: FileRecord) => isObsolete(record) || expired(record) };
}
