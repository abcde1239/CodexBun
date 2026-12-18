import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const pkg = require("electrobun/package.json");
const cli = join(dirname(require.resolve("electrobun/package.json")), pkg.bin.electrobun);

function prepare(cwd) {
  const result = spawnSync(process.execPath, [cli, "prepare"], { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  return result;
}

const initial = prepare(desktop);
const devkit = join(desktop, ".hutch", "devkit");
if (initial.status === 0) process.exit(0);
if (
  process.platform !== "win32" ||
  existsSync(devkit) ||
  !/could not project[^\n]+AccessDenied/.test(initial.stderr)
) {
  process.exit(initial.status ?? 1);
}

// Some Windows worktrees deny the final directory rename. Let Hutch build the
// same projection under TEMP, then validate the copied SDK in the real app.
const staging = mkdtempSync(join(tmpdir(), "codexbun-sdk-"));
try {
  for (const file of ["package.json", "electrobun.config.ts"]) {
    copyFileSync(join(desktop, file), join(staging, file));
  }
  if (prepare(staging).status !== 0) throw new Error("Could not prepare the staged SDK.");
  const source = join(staging, ".hutch", "devkit");
  mkdirSync(devkit);
  for (const name of readdirSync(source)) {
    if (name !== ".complete") cpSync(join(source, name), join(devkit, name), { recursive: true });
  }
  copyFileSync(join(source, ".complete"), join(devkit, ".complete"));
  process.exitCode = prepare(desktop).status ?? 1;
} finally {
  rmSync(staging, { recursive: true, force: true });
}
