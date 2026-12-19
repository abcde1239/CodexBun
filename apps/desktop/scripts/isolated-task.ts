import { resolve } from "node:path";
import {
  compensateIsolatedFile,
  IsolatedTaskFailure,
  runIsolatedTask,
} from "../src/host/workspace/worktrees/isolation/isolatedTask.ts";

const usage = `Usage:
  bun apps/desktop/scripts/isolated-task.ts run <repo> <runs-dir> [tracked-path ...] -- <absolute-program> [arg ...]
  bun apps/desktop/scripts/isolated-task.ts compensate <runs-dir> <task-uuid> <tracked-path>

Runs the explicitly trusted command in a new detached worktree; this is not a sandbox.
With paths, stdout must be a JSON array of {"path":"...","text":"..."} proposals.
Only host-applied proposals can be compensated. Requires local Windows NTFS for writes.
Use an existing local runs directory outside any Git checkout, under your control.
Creation uses the desktop's bounded checkout: primary repository on a local branch,
up to 512 committed ordinary files, 1 MiB per blob and 16 MiB total; no links or submodules.
Large repositories (including this monorepo) are outside this CLI's current scope.
Example (PowerShell, with Codex installed):
  bun apps/desktop/scripts/isolated-task.ts run C:\\projects\\repo C:\\agent-runs -- (Get-Command codex.exe).Source exec --sandbox workspace-write --ephemeral "Update the docs and describe what changed."
Direct writes (including this Codex example) are not attributable to the host journal.
Task stdout is shown on stderr in direct mode; the JSON result prints the retained
worktree, task ID and host-applied paths. An empty proposal creates no file receipts.
A failed command applies no proposal; existing worktree changes remain for review.
On error after execution starts, JSON includes status failed or partial. Only the
listed applied paths have compensation receipts; reviewPath, if present, is uncertain.
Compensation supports one existing, unchanged tracked UTF-8 file per invocation,
and only if its original checkout bytes matched the committed blob exactly.`;

try {
  const [action, first, second, ...rest] = process.argv.slice(2);
  if (action === "--help" && !first) process.stdout.write(usage + "\n");
  else if (action === "run" && first && second) {
    const boundary = rest.indexOf("--");
    const program = rest[boundary + 1];
    if (boundary < 0 || !program) throw new Error();
    const result = await runIsolatedTask({
      source: resolve(first),
      runs: resolve(second),
      paths: rest.slice(0, boundary),
      program,
      args: rest.slice(boundary + 2),
      onCreated: (id, worktree) => process.stderr.write(`Isolated task ${id}: ${worktree}\n`),
    });
    process.stdout.write(JSON.stringify(result) + "\n");
  } else if (action === "compensate" && first && second && rest.length === 1) {
    process.stdout.write(
      JSON.stringify(await compensateIsolatedFile(resolve(first), second, rest[0])) + "\n",
    );
  } else throw new Error();
} catch (error) {
  if (error instanceof IsolatedTaskFailure) {
    const result = error.result;
    process.stdout.write(
      JSON.stringify({
        status: result.applied.length || result.reviewPath ? "partial" : "failed",
        ...result,
      }) + "\n",
    );
  }
  process.stderr.write(
    "Isolated task refused or failed. Existing worktrees and journals were retained for review. Use --help for usage.\n",
  );
  process.exitCode = 1;
}
