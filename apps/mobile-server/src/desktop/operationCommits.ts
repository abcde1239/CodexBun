import { randomUUID } from "node:crypto";

// Only the authenticated loopback administration endpoint can consume a ticket.
export function operationCommits(now = Date.now) {
  const tickets = new Map<string, { until: number; allowed: () => boolean }>();
  return {
    clear: () => tickets.clear(),
    release: (id: string) => tickets.delete(id),
    async forward<T>(allowed: () => boolean, send: (ticket: string) => Promise<T>) {
      const time = now();
      for (const [id, lease] of tickets) if (lease.until <= time) tickets.delete(id);
      if (tickets.size >= 256 || !allowed()) throw new Error("rejected");
      const id = randomUUID();
      tickets.set(id, { until: time + 60_000, allowed });
      try {
        // A send can acknowledge reservation before its engine is ready to commit.
        return await send(id);
      } catch (error) {
        tickets.delete(id);
        throw error;
      }
    },
    consume(this: void, id: unknown) {
      if (typeof id !== "string") return false;
      const lease = tickets.get(id);
      tickets.delete(id);
      return !!lease && lease.until > now() && lease.allowed();
    },
  };
}
