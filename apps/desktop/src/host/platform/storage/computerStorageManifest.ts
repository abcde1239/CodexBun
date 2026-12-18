import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultComputerStoragePolicy,
  type ComputerStoragePolicy,
} from "../../../shared/computer/computerStorage.ts";
import type { openWindowsArchiveFiles } from "../windows/archivedStorageFiles.ts";
import { stat, checkParents, physical } from "./computerStorageFiles.ts";
export const MiB = 1024 ** 2;
export const sha256 = /^[a-f0-9]{64}$/;
const taskId = /^[a-f0-9-]{36}$/;
export const fileName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const ownership = /^[a-f0-9]{64}$/;
export const maxPayload = 192 * MiB;

export type Label = { application: string | null; purpose: string };
export type FileRecord = Label & {
  key: string;
  kind: "temporary" | "component" | "diagnostic";
  bytes: number;
  hash: string;
  stamp: string;
  version: string;
  lastUsedAt: number;
  task?: string;
  name?: string;
  retainedReason?: string;
  family?: string;
  owners?: number[];
};
export type Task = Label & { id: string; pid: number; directoryIdentity: string };
export type State = {
  format: 1;
  policy: ComputerStoragePolicy;
  records: FileRecord[];
  tasks: Task[];
};
export type NativeFiles = Awaited<ReturnType<typeof openWindowsArchiveFiles>>;
export function validPolicy(policy: ComputerStoragePolicy) {
  return (
    Number.isInteger(policy?.budgetMiB) &&
    policy.budgetMiB >= 1 &&
    policy.budgetMiB <= 4096 &&
    Number.isInteger(policy?.unusedDays) &&
    policy.unusedDays >= 1 &&
    policy.unusedDays <= 365
  );
}
export function validLabel(row: Label) {
  return (
    (row.application === null ||
      (typeof row.application === "string" && row.application.length <= 150)) &&
    typeof row.purpose === "string" &&
    row.purpose.length > 0 &&
    row.purpose.length <= 150
  );
}
function validRecord(record: FileRecord) {
  return (
    record &&
    validLabel(record) &&
    typeof record.key === "string" &&
    ownership.test(record.key) &&
    Number.isSafeInteger(record.bytes) &&
    record.bytes >= 0 &&
    record.bytes <= maxPayload &&
    typeof record.hash === "string" &&
    sha256.test(record.hash) &&
    typeof record.stamp === "string" &&
    typeof record.version === "string" &&
    record.version.length <= 200 &&
    Number.isFinite(record.lastUsedAt) &&
    (record.owners === undefined ||
      (record.kind === "component" &&
        Array.isArray(record.owners) &&
        record.owners.every((pid) => Number.isSafeInteger(pid) && pid > 0))) &&
    (record.kind === "temporary"
      ? typeof record.task === "string" &&
        taskId.test(record.task) &&
        typeof record.name === "string" &&
        fileName.test(record.name)
      : record.task === undefined &&
        record.name === undefined &&
        (record.kind === "component"
          ? typeof record.family === "string" && ownership.test(record.family)
          : record.kind === "diagnostic" &&
            typeof record.retainedReason === "string" &&
            record.retainedReason.length <= 300))
  );
}

/** Host-only: callers supply fixed trusted component definitions, never model or RPC paths. */
export function storageManifest(root: string) {
  const index = join(root, "state.json");
  function pathOf(record: FileRecord) {
    return record.task ? join(root, `task-${record.task}`, record.name!) : join(root, record.key);
  }

  function state(windows?: NativeFiles): State {
    if (stat(root)) checkParents(root, windows?.physical.bind(windows));
    const info = stat(index);
    if (!info)
      return { format: 1, policy: { ...defaultComputerStoragePolicy }, records: [], tasks: [] };
    physical(index, false, windows?.physical.bind(windows));
    if (info.size > BigInt(8 * MiB)) throw new Error("电脑操控存储清单过大。");
    const value = JSON.parse(readFileSync(index, "utf8")) as State;
    if (
      value?.format !== 1 ||
      !validPolicy(value.policy) ||
      !Array.isArray(value.records) ||
      !Array.isArray(value.tasks) ||
      !value.records.every(validRecord) ||
      !value.tasks.every(
        (task) =>
          task &&
          typeof task.id === "string" &&
          taskId.test(task.id) &&
          validLabel(task) &&
          typeof task.directoryIdentity === "string" &&
          Number.isSafeInteger(task.pid) &&
          task.pid > 0,
      ) ||
      new Set(value.records.map((record) => record.key)).size !== value.records.length ||
      new Set(
        value.records.map((record) =>
          process.platform === "win32" ? pathOf(record).toLowerCase() : pathOf(record),
        ),
      ).size !== value.records.length ||
      new Set(value.tasks.map((task) => task.id)).size !== value.tasks.length ||
      value.records.some(
        (record) => record.task && !value.tasks.some((task) => task.id === record.task),
      )
    )
      throw new Error("电脑操控存储清单无法核对。");
    return value;
  }

  function save(value: State, windows?: NativeFiles) {
    if (stat(index)) physical(index, false, windows?.physical.bind(windows));
    const scratch = join(root, `index-${randomUUID()}.tmp`);
    writeFileSync(scratch, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    try {
      renameSync(scratch, index);
    } finally {
      if (stat(scratch)) unlinkSync(scratch);
    }
  }

  return { index, pathOf, state, save };
}
