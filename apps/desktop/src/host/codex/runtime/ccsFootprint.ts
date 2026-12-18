import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CcsFootprint } from "@shared/composer/composerModel.ts";

// A file in the default location is a hint, never proof of active management.
// Do not open SQLite or read profiles, tokens, environment or auth.json.
export async function readCcsFootprint(home = homedir()): Promise<CcsFootprint> {
  try {
    return (await lstat(join(home, ".cc-switch", "cc-switch.db"))).isFile() ? "found" : "unknown";
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ENOENT" ? "not-found" : "unknown";
  }
}
