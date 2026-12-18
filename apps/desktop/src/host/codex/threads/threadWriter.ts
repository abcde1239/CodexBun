import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";

// Core holds an exclusive byte-range lock for the recorder lifetime, not just
// during a turn. A stale zero-byte file is not evidence of an active writer.
const localWriters = new Map<string, Set<symbol>>();
export function trackThreadWriter(id: string) {
  const key = id.toLowerCase();
  const token = Symbol();
  const writers = localWriters.get(key) ?? new Set<symbol>();
  writers.add(token);
  localWriters.set(key, writers);
  return () => {
    if (writers.delete(token) && !writers.size) localWriters.delete(key);
  };
}

export async function externalThreadWriter(id: string): Promise<boolean | null> {
  if (!isCodexThreadId(id) || process.platform !== "win32") return null;
  const key = id.toLowerCase();
  if (localWriters.has(key)) return false;
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  try {
    const file = await open(join(home, "thread-writer-locks", `${key}.lock`), "r");
    try {
      // Windows checks mandatory locks even at EOF. Never acquire a competing
      // lock, create a marker, or read a private rollout.
      await file.read(Buffer.alloc(1), 0, 1, 0);
      return false;
    } finally {
      await file.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code === "EBUSY") return !localWriters.has(key);
    return null;
  }
}
export const writerBusyMessage = "此会话正由其他应用写入，请在该应用中关闭会话后重试。";
export async function checkThreadWriter(id: string) {
  if (await externalThreadWriter(id)) throw new Error(writerBusyMessage);
}
