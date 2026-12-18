import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Progress } from "@codexbun/mobile-protocol/chats";

export function fingerprint(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

type Receipt = {
  route: string;
  signature: string;
  status: Progress["status"];
  result: string | null;
  turnId: string | null;
};

// A legacy operation ID has no expiration. Keep its compact receipt after evicting reply bodies.
export function operationReceipts(path: string) {
  let database: DatabaseSync | undefined;
  let closed = false;
  let secret: string | undefined;
  function db() {
    if (closed) throw Error("Mobile bridge closed");
    if (!database) {
      if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const opened = new DatabaseSync(path);
      try {
        opened.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON");
        opened.exec(`CREATE TABLE IF NOT EXISTS operations
          (op TEXT PRIMARY KEY, route TEXT NOT NULL, signature TEXT NOT NULL, status TEXT NOT NULL, result TEXT);
          CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS operation_turns
          (op TEXT PRIMARY KEY REFERENCES operations(op) ON DELETE CASCADE, turnId TEXT NOT NULL)`);
        opened
          .prepare("INSERT OR IGNORE INTO identity VALUES (1, ?)")
          .run(randomBytes(32).toString("hex"));
        secret = opened.prepare("SELECT secret FROM identity WHERE id=1").get()!.secret as string;
        database = opened;
      } catch (error) {
        opened.close();
        throw error;
      }
    }
    return database;
  }
  return {
    identity(...parts: string[]) {
      db();
      const h = createHmac("sha256", secret!).update(JSON.stringify(parts)).digest("hex");
      return [
        h.slice(0, 8),
        h.slice(8, 12),
        h.slice(12, 16),
        h.slice(16, 20),
        h.slice(20, 32),
      ].join("-");
    },
    get(op: string) {
      return db()
        .prepare(
          `SELECT route, signature, status, result, turnId
           FROM operations LEFT JOIN operation_turns USING (op) WHERE operations.op=?`,
        )
        .get(op) as Receipt | undefined;
    },
    reserve(op: string, route: string, signature: string) {
      db()
        .prepare("INSERT INTO operations VALUES (?, ?, ?, 'pending', NULL)")
        .run(op, route, signature);
    },
    observeTurn(op: string, turnId: string) {
      db()
        .prepare(
          `INSERT OR IGNORE INTO operation_turns (op, turnId)
           SELECT op, ? FROM operations WHERE op=? AND status='pending'`,
        )
        .run(turnId, op);
    },
    recover(op: string, status: "completed" | "failed" | "interrupted") {
      db()
        .prepare("UPDATE operations SET status=? WHERE op=? AND status IN ('pending', 'unknown')")
        .run(status, op);
    },
    update(op: string, status: Progress["status"], result: string | null = null) {
      db().prepare("UPDATE operations SET status=?, result=? WHERE op=?").run(status, result, op);
    },
    release(op: string) {
      db().prepare("DELETE FROM operations WHERE op=?").run(op);
    },
    close(this: void) {
      closed = true;
      database?.close();
      database = undefined;
    },
  };
}
