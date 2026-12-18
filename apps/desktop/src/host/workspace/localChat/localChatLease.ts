import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isCodexThreadId } from "../../../shared/conversation/codexThreadId.ts";

// Empty dedicated SQLite files are lock identities only. The engine takes an OS
// shared or exclusive lock, released on close or process death. Never unlink a
// lease file: replacing its inode would split the lock between processes.
export function localChatLease(
  base: string,
  id: string,
  mode: "activity" | "mutation" | "inspect",
) {
  if (!isCodexThreadId(id) || realpathSync.native(base) !== base) throw new Error("会话目录无效。");
  const path = join(base, id + ".activity.sqlite");
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    // Older archived sessions have never opened under this lease protocol.
    if (mode === "inspect") return () => {};
    try {
      closeSync(openSync(path, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size !== 0 ||
    realpathSync.native(path) !== path ||
    ["-wal", "-shm", "-journal"].some((suffix) =>
      lstatSync(path + suffix, { throwIfNoEntry: false }),
    )
  )
    throw new Error("会话活动锁文件无效。");
  const db = new DatabaseSync(path, { readOnly: mode === "activity" });
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec(mode === "activity" ? "BEGIN" : "BEGIN EXCLUSIVE");
    // A deferred read transaction acquires its lock on the first actual read.
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
    return () => db.close();
  } catch {
    db.close();
    throw new Error("此会话正在其他窗口使用，请先关闭或切换会话。");
  }
}
