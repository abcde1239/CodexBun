import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type {
  DesktopConversationEvent,
  RestoredTurn,
  ToolDetailEvent,
} from "@shared/conversation/conversation.ts";
import { readToolDetail } from "../events/toolDetails.ts";
export function planProgressStore(path: string) {
  const positions = new Map<string, { seen?: Set<string>; before?: string }>();
  const key = (workspace: string, thread: string, turn: string) =>
    createHash("sha256")
      .update(JSON.stringify([workspace, thread, turn]))
      .digest("hex");
  function use<T>(write: boolean, run: (db: DatabaseSync) => T): T | undefined {
    let db: DatabaseSync | undefined;
    try {
      if (write) mkdirSync(dirname(path), { recursive: true });
      db = new DatabaseSync(path, { readOnly: !write });
      if (write)
        db.exec(
          "CREATE TABLE IF NOT EXISTS plans (owner TEXT PRIMARY KEY, plan TEXT NOT NULL, observed INTEGER NOT NULL)",
        );
      return run(db);
    } catch {
      return undefined;
    } finally {
      db?.close();
    }
  }
  return {
    observe({ workspacePath, event }: DesktopConversationEvent) {
      if (!("threadId" in event) || !("turnId" in event)) return;
      const owner = JSON.stringify([workspacePath, event.threadId, event.turnId]);
      if (event.type === "completed" || event.type === "interrupted") {
        positions.delete(owner);
        return;
      }
      if (!("itemId" in event) || !event.itemId) return;
      let position = positions.get(owner);
      if (!position) {
        position = { seen: new Set() };
        positions.set(owner, position);
        if (positions.size > 128) positions.delete(positions.keys().next().value!);
      }
      if (event.type !== "toolDetail" || event.toolType !== "planProgress") {
        if (position.seen && !position.seen.has(event.itemId)) {
          position.seen.add(event.itemId);
          position.before = event.itemId;
        }
        return;
      }
      if (!event.steps) return;
      // Subsequent plan updates keep the placement captured by the first update.
      position.seen = undefined;
      use(true, (db) => {
        db.prepare(
          "INSERT INTO plans VALUES (?, ?, ?) ON CONFLICT(owner) DO UPDATE SET plan=excluded.plan, observed=excluded.observed",
        ).run(
          key(workspacePath, event.threadId, event.turnId),
          JSON.stringify({
            plan: event.steps,
            explanation: event.text,
            placement: { known: true, before: position.before ?? null },
          }),
          Date.now(),
        );
        db.exec(
          "DELETE FROM plans WHERE owner IN (SELECT owner FROM plans ORDER BY observed DESC LIMIT -1 OFFSET 500)",
        );
      });
    },
    restore(workspace: string, turns: RestoredTurn[]) {
      if (!turns.length) return turns;
      return (
        use(false, (db) => {
          const lookup = db.prepare("SELECT plan FROM plans WHERE owner=?");
          return turns.map((turn) => {
            if (
              turn.events.some(
                (event) => event.type === "toolDetail" && event.toolType === "planProgress",
              )
            )
              return turn;
            const row = lookup.get(key(workspace, turn.threadId, turn.turnId));
            if (typeof row?.plan !== "string") return turn;
            let event: ToolDetailEvent | undefined;
            let placement: { known?: boolean; before?: string | null } | undefined;
            try {
              const snapshot = JSON.parse(row.plan);
              event = readToolDetail("turn/plan/updated", snapshot, turn.threadId, turn.turnId);
              placement = snapshot.placement;
            } catch {
              // A malformed snapshot must not hide the other plans on this history page.
              return turn;
            }
            if (!event) return turn;
            const at =
              placement?.known === true
                ? placement.before === null
                  ? -1
                  : turn.events.findLastIndex(
                      (value) => "itemId" in value && value.itemId === placement.before,
                    )
                : -2;
            if (at === -2 || (at === -1 && placement?.before !== null))
              return {
                ...turn,
                events: [...turn.events, { ...event, restoredPlacement: "unknown" as const }],
              };
            const events = [...turn.events];
            events.splice(at + 1, 0, event);
            return { ...turn, events };
          });
        }) ?? turns
      );
    },
  };
}
