import { randomUUID } from "node:crypto";
import type { GitUnstageCandidate } from "./unstage.ts";

export function createGitUnstagePreviews() {
  let generation = 0;
  const issued = new Map<string, GitUnstageCandidate>();
  function clear() {
    generation++;
    issued.clear();
  }
  return {
    generation: () => generation,
    clear,
    issue(snapshot: number, candidate: GitUnstageCandidate) {
      if (snapshot !== generation) return;
      if (issued.size >= 8) {
        const oldest = issued.keys().next();
        if (!oldest.done) issued.delete(oldest.value);
      }
      const ticket = randomUUID();
      issued.set(ticket, candidate);
      return ticket;
    },
    take(ticket: unknown, path: unknown) {
      if (typeof ticket !== "string" || ticket.length !== 36 || typeof path !== "string") return;
      const candidate = issued.get(ticket);
      if (!candidate || candidate.path !== path) return;
      clear();
      return candidate;
    },
  };
}
