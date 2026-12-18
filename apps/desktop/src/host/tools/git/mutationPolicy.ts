import { opendir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { findGit, runGit } from "./process.ts";
import { excludeWindowsReparse, physical } from "./unstage.ts";

const unsupported = () => new Error("Repository hook policy prevents this Git mutation.");
const maxConfigBytes = 128 * 1024;
const maxHookEntries = 256;

// The caller has already verified the canonical, non-linked repository layout.
export async function assertNoRepositoryMutationHooks(adminDir: string): Promise<void> {
  const checked = new Set<string>();
  await physical(adminDir, "dir", checked);
  const configPath = join(adminDir, "config");
  const config = await physical(configPath, "file", checked, false);
  const hooksPath = join(adminDir, "hooks");
  const hooks = await physical(hooksPath, "dir", checked, false);
  await excludeWindowsReparse(checked);

  if (config) {
    if (config.size > BigInt(maxConfigBytes)) throw unsupported();
    const git = await findGit(dirname(adminDir));
    const result = await runGit(
      git,
      ["config", "--file", configPath, "--no-includes", "--null", "--get-all", "core.hooksPath"],
      maxConfigBytes,
      true,
    );
    // Exit 0 means the key exists, even if its value is empty or valueless.
    if (result.truncated || result.code !== 1) throw unsupported();
  }

  if (!hooks) return;
  let entries = 0;
  for await (const entry of await opendir(hooksPath)) {
    // Only ordinary sample files are safe to ignore across platforms.
    if (++entries > maxHookEntries || !entry.isFile() || !entry.name.endsWith(".sample")) {
      throw unsupported();
    }
  }
}
