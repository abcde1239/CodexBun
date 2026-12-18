import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

type LaunchCommand = { file: string; prefix: string[] };

export class CodexCliNotFoundError extends Error {}

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

let selectedBinary: (() => string | null) | undefined;
export function installCliPathReader(reader: (() => string | null) | undefined) {
  selectedBinary = reader;
}

// Resolve before changing to the selected project: a project-local executable must not shadow PATH.
export function resolveCodexCommand(
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): LaunchCommand {
  override = override || selectedBinary?.() || undefined;
  if (override) {
    if (!isAbsolute(override)) throw new Error("CODEXBUN_CODEX_BINARY must be an absolute path");
    return { file: override, prefix: [] };
  }
  return resolvePathCodexCommand(env, platform);
}

export function resolvePathCodexCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): LaunchCommand {
  // Bun's Windows Worker exposes the inherited key with its original casing (usually "Path").
  const pathKey =
    platform === "win32" && env.PATH === undefined
      ? Object.keys(env).find((key) => key.toUpperCase() === "PATH")
      : "PATH";
  const dirs = (env[pathKey ?? "PATH"] ?? "")
    .split(delimiter)
    .map((dir) => dir.replace(/^"(.*)"$/, "$1"))
    .filter(isAbsolute);
  for (const dir of dirs) {
    const native = join(dir, platform === "win32" ? "codex.exe" : "codex");
    if (isFile(native)) return { file: native, prefix: [] };
    if (platform === "win32" && isFile(join(dir, "codex.cmd"))) {
      // Standard global npm layout: invoke its own JS entry point without cmd.exe or shell quoting.
      const entry = join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
      if (!isFile(entry)) continue;
      const node = [dir, ...dirs].map((path) => join(path, "node.exe")).find(isFile);
      if (!node) throw new Error("Codex npm launcher found, but node.exe is not on PATH");
      return { file: node, prefix: [entry] };
    }
  }
  throw new CodexCliNotFoundError(
    "Codex CLI not found. Install Codex on PATH or set CODEXBUN_CODEX_BINARY to its executable's absolute path.",
  );
}
