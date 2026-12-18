import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import type {
  ComputerTaskGrant,
  ComputerTaskGrantKey,
  ComputerTaskGrants,
} from "@shared/computer/computerUse.ts";

type Storage = {
  readJson: (file: string) => unknown;
  write: (file: string, value: object) => void;
  withLock: <T>(file: string, operation: () => T) => T;
};
type Session = Extract<ComputerTaskGrant, { kind: "session" }>;
type App = Extract<ComputerTaskGrant, { kind: "app" }> & { targetId: string };
type Legacy = Session | App;
type RememberedComputerCapability = "read" | "navigate" | "page";
export type ComputerCapabilityKey = {
  stableTargetId: string;
  contextId: string;
  capability: RememberedComputerCapability;
  recipientId?: string;
};
type ComputerCapabilityScope = ComputerCapabilityKey & {
  label: string;
  recipientLabel?: string;
} & (
    | { scope: "chat"; workspacePath: string; threadId: string }
    | { scope: "persistent"; workspacePath?: never; threadId?: never }
  );
type Entry = ComputerCapabilityScope & { id: string; version: 1 };

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const observers = new Map<string, Set<(id: string) => void>>();

export function computerGrantText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= limit &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  );
}

function legacyEntry(entry: unknown): entry is Legacy {
  if (!entry || typeof entry !== "object") return false;
  const row = entry as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    uuid.test(row.id) &&
    computerGrantText(row.label, 512) &&
    (row.kind === "session"
      ? typeof row.workspacePath === "string" &&
        isAbsolute(row.workspacePath) &&
        computerGrantText(row.threadId, 100)
      : row.kind === "app" && computerGrantText(row.targetId, 1024))
  );
}

function capabilityEntry(entry: unknown): entry is Entry {
  if (!entry || typeof entry !== "object") return false;
  const row = entry as Record<string, unknown>;
  return (
    (row.recipientLabel === undefined || computerGrantText(row.recipientLabel, 512)) &&
    row.version === 1 &&
    typeof row.id === "string" &&
    uuid.test(row.id) &&
    computerGrantText(row.label, 512) &&
    computerGrantText(row.stableTargetId, 1024) &&
    computerGrantText(row.contextId, 1024) &&
    (row.capability === "read"
      ? computerGrantText(row.recipientId, 1024)
      : (row.capability === "navigate" || row.capability === "page") &&
        row.recipientId === undefined) &&
    (row.scope === "chat"
      ? typeof row.workspacePath === "string" &&
        isAbsolute(row.workspacePath) &&
        computerGrantText(row.threadId, 100)
      : row.scope === "persistent" && row.workspacePath === undefined && row.threadId === undefined)
  );
}

function sameCapability(left: ComputerCapabilityKey, right: ComputerCapabilityKey) {
  return (
    left.stableTargetId === right.stableTargetId &&
    left.contextId === right.contextId &&
    left.capability === right.capability &&
    left.recipientId === right.recipientId
  );
}

export function createComputerTaskGrantStore(root: string, { readJson, write, withLock }: Storage) {
  const legacyFile = join(root, "computer-task-grants.json");
  const file = join(root, "computer-task-capabilities-v1.json");
  function old(): Legacy[] {
    const value = readJson(legacyFile);
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(legacyEntry))
      throw new Error("无法读取旧版电脑任务授权。");
    return value;
  }
  function read(): Entry[] {
    const value = readJson(file);
    if (value === undefined) return [];
    if (
      !Array.isArray(value) ||
      !value.every(capabilityEntry) ||
      new Set(value.map(({ id }) => id)).size !== value.length
    )
      throw new Error("无法读取版本化电脑权限。");
    return value;
  }

  return {
    findCapability(
      workspacePath: string,
      threadId: string | null,
      capability: ComputerCapabilityKey,
    ) {
      return read().find(
        (row) =>
          sameCapability(row, capability) &&
          (row.scope === "persistent" ||
            (row.workspacePath === workspacePath && row.threadId === threadId)),
      )?.id;
    },
    has: (id: string) => read().some((row) => row.id === id),
    rememberCapability(scope: ComputerCapabilityScope) {
      return withLock(file, () => {
        const rows = read();
        const existing = rows.find(
          (row) =>
            row.scope === scope.scope &&
            sameCapability(row, scope) &&
            row.workspacePath === scope.workspacePath &&
            row.threadId === scope.threadId,
        );
        if (existing) return existing.id;
        const entry = { ...scope, id: randomUUID(), version: 1 };
        if (!capabilityEntry(entry)) throw new Error("无效的电脑权限记录。");
        write(file, [...rows, entry]);
        return entry.id;
      });
    },
    promoteCapability(input: ComputerTaskGrantKey) {
      if (typeof input?.id !== "string" || !uuid.test(input.id))
        throw new Error("无效的电脑任务授权标识。");
      return withLock(file, () => {
        const rows = read();
        const source = rows.find((row) => row.id === input.id && row.scope === "chat");
        if (!source) return false;
        if (rows.some((row) => row.scope === "persistent" && sameCapability(row, source)))
          return false;
        const { stableTargetId, contextId, capability, label, recipientId, recipientLabel } =
          source;
        const entry = {
          id: randomUUID(),
          version: 1,
          scope: "persistent",
          stableTargetId,
          contextId,
          capability,
          label,
          ...(recipientId && { recipientId }),
          ...(recipientLabel && { recipientLabel }),
        };
        if (!capabilityEntry(entry)) throw new Error("无效的电脑权限记录。");
        write(file, [...rows, entry]);
        return true;
      });
    },
    subscribe(onRevoked: (id: string) => void) {
      let listeners = observers.get(file);
      if (!listeners) observers.set(file, (listeners = new Set()));
      listeners.add(onRevoked);
      return () => {
        listeners.delete(onRevoked);
        if (!listeners.size && observers.get(file) === listeners) observers.delete(file);
      };
    },
    list(): ComputerTaskGrants {
      return {
        rows: [
          ...read().map(
            ({ id, capability, scope, label, workspacePath, threadId, recipientLabel }) => ({
              id,
              kind: "capability" as const,
              capability,
              scope,
              label,
              ...(recipientLabel && { recipientLabel }),
              ...(workspacePath && { workspacePath }),
              ...(threadId && { threadId }),
            }),
          ),
          ...old().map((row) =>
            row.kind === "session"
              ? {
                  id: row.id,
                  kind: row.kind,
                  label: row.label,
                  workspacePath: row.workspacePath,
                  threadId: row.threadId,
                  needsReauthorization: true as const,
                }
              : {
                  id: row.id,
                  kind: row.kind,
                  label: row.label,
                  needsReauthorization: true as const,
                },
          ),
        ],
      };
    },
    revoke(input: ComputerTaskGrantKey) {
      const id = input?.id;
      if (typeof id !== "string" || !uuid.test(id)) throw new Error("无效的电脑任务授权标识。");
      const remove = <T extends { id: string }>(path: string, get: () => T[]) =>
        withLock(path, () => {
          const rows = get();
          const remaining = rows.filter((row) => row.id !== id);
          if (rows.length === remaining.length) return false;
          write(path, remaining);
          return true;
        });
      if (!remove(file, read)) return remove(legacyFile, old);
      for (const listener of observers.get(file) ?? []) listener(id);
      return true;
    },
  };
}
