import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// Replay protection lasts for the entire window, including across retired lanes.
// SQLite owns the unnamed temporary database and deletes it on close.
function openRequestTable() {
  const db = new DatabaseSync("");
  try {
    db.exec("PRAGMA cache_size=-256; CREATE TABLE issued (id BLOB PRIMARY KEY) WITHOUT ROWID");
    return {
      db,
      add: db.prepare("INSERT OR IGNORE INTO issued VALUES (?)"),
      undo: db.prepare("DELETE FROM issued WHERE id = ?"),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createWindowRequestIds() {
  let table: ReturnType<typeof openRequestTable> | undefined;
  let closed = false;
  return {
    issue<T>(id: string, accept: () => T, duplicate = "请求标识无效或已使用。"): T {
      if (closed || typeof id !== "string" || !id.trim()) throw new Error(duplicate);
      const key = createHash("sha256").update(id, "utf16le").digest();
      const records = (table ??= openRequestTable());
      if (!records.add.run(key).changes) throw new Error(duplicate);
      try {
        return accept();
      } catch (error) {
        records.undo.run(key);
        throw error;
      }
    },
    close() {
      closed = true;
      table?.db.close();
      table = undefined;
    },
  };
}
