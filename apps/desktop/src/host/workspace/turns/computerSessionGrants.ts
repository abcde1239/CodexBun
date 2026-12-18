import { randomUUID } from "node:crypto";
import type { ComputerTaskGrant, ComputerTaskGrantKey } from "@shared/computer/computerUse.ts";

type SessionRow = Extract<ComputerTaskGrant, { kind: "capability"; scope: "session" }>;
type ReviewDelegation = Extract<ComputerTaskGrant, { kind: "review-delegation" }>;
type Entry = { row: SessionRow | ReviewDelegation; lifetime: AbortSignal; mobile?: true };

/** One window owns these permissions. Scope keys stay in memory and never reach settings. */
export function createComputerSessionGrants() {
  const entries = new Map<string, Entry>();
  const connections = new Map<AbortSignal, { keys: Set<string>; clear: () => void }>();
  const observers = new Set<(id: string) => void>();
  let open = true;

  function remove(key: string) {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    const owner = connections.get(entry.lifetime);
    owner?.keys.delete(key);
    if (owner && !owner.keys.size) {
      connections.delete(entry.lifetime);
      entry.lifetime.removeEventListener("abort", owner.clear);
    }
    for (const listener of observers) listener(entry.row.id);
    return true;
  }

  function clear() {
    for (const key of Array.from(entries.keys())) remove(key);
  }

  function remember(
    key: string,
    details: Omit<SessionRow, "id"> | Omit<ReviewDelegation, "id">,
    lifetime: AbortSignal,
    mobile?: true,
  ) {
    if (!open) throw new DOMException("电脑任务授权已失效。", "AbortError");
    lifetime.throwIfAborted();
    const previous = entries.get(key);
    if (previous?.lifetime === lifetime) return previous.row.id;
    if (previous) remove(key);
    let owner = connections.get(lifetime);
    if (!owner) {
      const keys = new Set<string>();
      owner = {
        keys,
        clear: () => {
          for (const id of Array.from(keys)) remove(id);
        },
      };
      connections.set(lifetime, owner);
      lifetime.addEventListener("abort", owner.clear, { once: true });
    }
    const id = randomUUID();
    owner.keys.add(key);
    entries.set(key, { row: { ...details, id }, lifetime, mobile });
    return id;
  }

  return {
    find(key: string, lifetime: AbortSignal) {
      const entry = entries.get(key);
      return entry?.lifetime === lifetime ? entry.row.id : undefined;
    },
    hasForRoute(lifetime: AbortSignal, workspacePath: string, threadId: string) {
      if (lifetime.aborted) return false;
      const owner = connections.get(lifetime);
      for (const key of owner?.keys ?? []) {
        const row = entries.get(key)?.row;
        if (row?.workspacePath === workspacePath && row.threadId === threadId) return true;
      }
      return false;
    },
    has: (id: string) => Array.from(entries.values()).some(({ row }) => row.id === id),
    remember(
      key: string,
      details: Omit<SessionRow, "id" | "kind" | "scope">,
      lifetime: AbortSignal,
    ) {
      return remember(key, { ...details, kind: "capability", scope: "session" }, lifetime);
    },
    delegateReview(
      key: string,
      details: Omit<ReviewDelegation, "id" | "kind" | "scope">,
      lifetime: AbortSignal,
      mobile?: true,
    ) {
      return remember(
        key,
        { ...details, kind: "review-delegation", scope: "session" },
        lifetime,
        mobile,
      );
    },
    subscribe(listener: (id: string) => void) {
      observers.add(listener);
      return () => observers.delete(listener);
    },
    list: () => Array.from(entries.values(), ({ row }) => ({ ...row })),
    revoke(input: ComputerTaskGrantKey) {
      for (const [key, { row }] of entries) {
        if (row.id === input?.id) return remove(key);
      }
      return false;
    },
    revokeMobileDelegations() {
      for (const [key, entry] of entries) if (entry.mobile) remove(key);
    },
    clear,
    close() {
      open = false;
      clear();
      observers.clear();
    },
  };
}
