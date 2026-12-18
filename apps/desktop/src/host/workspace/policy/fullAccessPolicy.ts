import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function createFullAccessPolicy(userData: string) {
  const file = join(userData, "full-access-policy.json");
  function read(): boolean {
    let data: string;
    try {
      data = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw error;
    }
    const enabled: unknown = JSON.parse(data)?.enabled;
    if (typeof enabled !== "boolean") throw new Error("无法读取完全访问设置。");
    return enabled;
  }
  return {
    read,
    available(this: void) {
      try {
        return read();
      } catch {
        return false;
      }
    },
    set(input: { enabled: boolean }) {
      if (typeof input?.enabled !== "boolean") throw new Error("无效的完全访问设置。");
      mkdirSync(userData, { recursive: true });
      const temp = file + "." + randomUUID() + ".tmp";
      try {
        writeFileSync(temp, JSON.stringify({ enabled: input.enabled }), {
          flag: "wx",
          mode: 0o600,
        });
        renameSync(temp, file);
        return input.enabled;
      } finally {
        rmSync(temp, { force: true });
      }
    },
  };
}
