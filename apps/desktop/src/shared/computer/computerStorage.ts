export const defaultComputerStoragePolicy = { budgetMiB: 100, unusedDays: 30 };

export type ComputerStoragePolicy = { budgetMiB: number; unusedDays: number };
export type ComputerStorageKind = "driver" | "component" | "temporary" | "diagnostic";
export type ComputerStorageProtection = "readOnly" | "active" | "modified" | "unknown";
export type ComputerStorageEntry = {
  key: string;
  kind: ComputerStorageKind;
  application: string | null;
  purpose: string;
  bytes: number;
  lastUsedAt: number | null;
  protection: ComputerStorageProtection | null;
  retainedReason?: string;
};

export type ComputerStorageInventory = {
  status: "ready" | "partial" | "unavailable";
  entries: ComputerStorageEntry[];
  totalBytes: number;
  reclaimableBytes: number;
  componentBytes: number;
  policy: ComputerStoragePolicy;
  overBudget: boolean;
};

export type ComputerStorageRequest =
  | { action: "inventory" }
  | { action: "savePolicy"; policy: ComputerStoragePolicy }
  | { action: "preview"; keys: string[] }
  | { action: "confirm"; version: string; keys: string[] };

export type ComputerStorageResult =
  | { action: "inventory" | "savePolicy"; inventory: ComputerStorageInventory }
  | {
      action: "preview";
      version: string;
      entries: ComputerStorageEntry[];
      estimatedBytes: number;
    }
  | {
      action: "confirm";
      status: "completed" | "stale";
      deletedBytes: number;
      deletedCount: number;
      skipped: { key: string; reason: ComputerStorageProtection | "missing" }[];
      failed: string[];
      inventory: ComputerStorageInventory;
    };
