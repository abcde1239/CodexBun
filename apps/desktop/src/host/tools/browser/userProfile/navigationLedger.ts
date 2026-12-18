import { createHmac, randomBytes } from "node:crypto";

const maxEntries = 256;
const lifetimeMs = 10 * 60_000;

export type NavigationLedger = {
  has(instance: string, href: string): boolean;
  mark(instance: string, href: string, unverified: boolean): void;
};

export function createNavigationLedger() {
  const secret = randomBytes(32);
  const entries = new Map<string, number>();
  let closed = false;

  function scope(threadId: string | null): NavigationLedger {
    const digest = (instance: string, href: string) =>
      createHmac("sha256", secret)
        .update(JSON.stringify([threadId, instance, new URL(href).href]))
        .digest("base64url");
    return {
      has(instance, href) {
        if (closed) return false;
        const key = digest(instance, href);
        const expires = entries.get(key);
        if (expires === undefined) return false;
        if (expires > performance.now()) return true;
        entries.delete(key);
        return false;
      },
      mark(instance, href, unverified) {
        if (closed) return;
        const key = digest(instance, href);
        entries.delete(key);
        if (!unverified) return;
        const now = performance.now();
        for (const [candidate, expires] of entries) {
          if (expires > now) break;
          entries.delete(candidate);
        }
        entries.set(key, now + lifetimeMs);
        if (entries.size > maxEntries) {
          const oldest = entries.keys().next();
          if (!oldest.done) entries.delete(oldest.value);
        }
      },
    };
  }

  return {
    ...scope(null),
    forThread: (threadId: string) => scope(threadId),
    close() {
      closed = true;
      entries.clear();
      secret.fill(0);
    },
  };
}
