import { readProjectThreadHistory } from "../../codex/threads/projectThreads.ts";
import type { ProjectChecks } from "./checkEvidence.ts";

// The engine reader verifies the route before the workspace joins its own evidence.
export async function readProjectCheckHistory(
  checks: ProjectChecks | undefined,
  ...args: Parameters<typeof readProjectThreadHistory>
) {
  const turns = await readProjectThreadHistory(...args);
  args[2].throwIfAborted();
  return checks ? checks.history(args[0], args[3], turns, args[9]) : turns;
}
