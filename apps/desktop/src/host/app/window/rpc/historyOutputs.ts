import { createHash, randomUUID } from "node:crypto";
import type { RestoredTurn } from "@shared/conversation/conversation.ts";

// A window owns at most one active output table. If the budget fills, keep the
// original payload inline rather than evicting a handle a visible card needs.
export function historyOutputs() {
  let owner: string | undefined,
    bytes = 0;
  const salt = randomUUID();
  const values = new Map<string, string>();
  function reset() {
    owner = undefined;
    bytes = 0;
    values.clear();
  }
  function select(workspace: string, thread: string | null) {
    const key = thread ? JSON.stringify([workspace, thread]) : undefined;
    if (owner !== key) {
      reset();
      owner = key;
    }
    return key;
  }
  function project(workspace: string, turns: RestoredTurn[]) {
    const thread = turns[0]?.threadId;
    if (!thread) return turns;
    const key = select(workspace, thread);
    return turns.map((turn) => {
      if (turn.threadId !== thread || turn.status !== "completed") return turn;
      let changed = false;
      const events = turn.events.map((event) => {
        if (event.type !== "commandCompleted" && event.type !== "mcpToolCall") return event;
        if (event.status !== "completed") return event;
        const text = event.type === "mcpToolCall" ? event.detail?.result : event.aggregatedOutput;
        if (!text || text.length < 4096) return event;
        const ticket = createHash("sha256")
          .update(JSON.stringify([salt, key, turn.turnId, event.itemId, event.type]))
          .update(text)
          .digest("hex");
        if (!values.has(ticket)) {
          const size = 2 * text.length;
          if (bytes + size > 12 * 1024 * 1024) return event;
          bytes += size;
          values.set(ticket, text);
        }
        changed = true;
        const deferredOutput = { workspacePath: workspace, threadId: thread, ticket };
        return event.type === "mcpToolCall"
          ? { ...event, detail: { ...event.detail, result: undefined }, deferredOutput }
          : { ...event, aggregatedOutput: null, deferredOutput };
      });
      return changed ? { ...turn, events } : turn;
    });
  }
  function lookup(workspace: string, thread: string, ticket: string) {
    if (owner !== JSON.stringify([workspace, thread]) || !values.has(ticket))
      throw Error("历史输出已失效。");
    return values.get(ticket)!;
  }
  return { project, lookup, reset, select };
}
