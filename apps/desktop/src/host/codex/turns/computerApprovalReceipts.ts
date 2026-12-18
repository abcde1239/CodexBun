import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isComputerApprovalReceipt } from "@codexbun/mobile-protocol/computerApproval";
import type { CommandApprovalEvent } from "@shared/conversation/conversation.ts";

type Closed = Extract<CommandApprovalEvent, { type: "commandApprovalClosed" }>;
const maxReceipt = 8192;
const maxThreadRows = 96;
function scopeKey(workspace: string, threadId: string) {
  return createHash("sha256")
    .update(JSON.stringify([workspace, threadId]))
    .digest("hex");
}

export function createComputerApprovalReceipts(path: string) {
  const pending = new Map<
    string,
    { scope: string; turn: string; item: string; key: string; data: string }
  >();
  function flush() {
    let db: DatabaseSync | undefined;
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      db = new DatabaseSync(path);
      db.exec(`
        PRAGMA busy_timeout = 0;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS computer_approval_receipts (
          scope TEXT NOT NULL, turn TEXT NOT NULL, item TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
          UNIQUE (scope, turn, item)
        );`);
      const insert = db.prepare(
        "INSERT OR IGNORE INTO computer_approval_receipts VALUES (?, ?, ?, ?, ?)",
      );
      for (const row of pending.values())
        insert.run(row.scope, row.turn, row.item, row.key, row.data);
      db.exec(`DELETE FROM computer_approval_receipts WHERE rowid IN (
        SELECT rowid FROM computer_approval_receipts ORDER BY rowid DESC LIMIT -1 OFFSET 512
      ); COMMIT;`);
    } catch {
      // An unavailable history file cannot change an already-settled decision.
    } finally {
      pending.clear();
      db?.close();
    }
  }
  return {
    remember(workspace: string, event: Closed) {
      if (
        pending.size >= 32 ||
        !isComputerApprovalReceipt(event.computerApprovalReceipt) ||
        [event.turnId, event.itemId, event.approvalKey].some((key) => !key || key.length > 256)
      )
        return;
      const data = JSON.stringify(event.computerApprovalReceipt);
      if (Buffer.byteLength(data) > maxReceipt) return;
      const scope = scopeKey(workspace, event.threadId);
      const id = JSON.stringify([scope, event.turnId, event.itemId]);
      if (pending.has(id)) return;
      if (!pending.size) setImmediate(flush);
      pending.set(id, {
        scope,
        turn: event.turnId,
        item: event.itemId,
        key: event.approvalKey,
        data,
      });
    },
    read(workspace: string, threadId: string, turnIds: ReadonlySet<string>) {
      const scope = scopeKey(workspace, threadId);
      const entries = new Map<string, Closed>();
      function add(turn: unknown, item: unknown, key: unknown, data: unknown) {
        if (
          entries.size >= maxThreadRows ||
          typeof turn !== "string" ||
          !turnIds.has(turn) ||
          typeof item !== "string" ||
          !item ||
          item.length > 256 ||
          typeof key !== "string" ||
          !key ||
          key.length > 256 ||
          typeof data !== "string" ||
          Buffer.byteLength(data) > maxReceipt
        )
          return;
        const id = JSON.stringify([turn, item]);
        if (entries.has(id)) return;
        try {
          const value: unknown = JSON.parse(data);
          if (!isComputerApprovalReceipt(value)) return;
          entries.set(id, {
            type: "commandApprovalClosed",
            threadId,
            turnId: turn,
            itemId: item,
            approvalKey: key,
            computerApprovalReceipt: value,
          });
        } catch {
          // A malformed receipt does not hide other history.
        }
      }
      for (const entry of [...pending.values()].reverse()) {
        if (entry.scope === scope) add(entry.turn, entry.item, entry.key, entry.data);
      }
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(path, { readOnly: true });
        for (const row of db
          .prepare(`SELECT turn, item, key, data FROM computer_approval_receipts
          WHERE scope = ? AND length(CAST(data AS BLOB)) <= ? ORDER BY rowid DESC LIMIT 512`)
          .iterate(scope, maxReceipt))
          add(row.turn, row.item, row.key, row.data);
      } catch {
        // No approval receipts have been saved yet or the file is unavailable.
      } finally {
        db?.close();
      }
      return [...entries.values()].reverse();
    },
  };
}
