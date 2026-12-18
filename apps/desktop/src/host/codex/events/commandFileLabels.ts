import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, parse, relative, resolve, sep } from "node:path";
import { isProjectFileLabel, isPrivateProjectRootPart } from "../../platform/files/projectFiles.ts";

const maxActions = 64;
const maxLabels = 16;
const maxLabelLength = 240;
const maxPathLength = 2048;
const windows = process.platform === "win32";
const nativeSeparator = windows ? /[\\/]/ : "/";

function localAbsolute(path: string) {
  return isAbsolute(path) && (windows ? /^[a-z]:[\\/]/i.test(path) : !path.startsWith("//"));
}

function plainPath(path: string) {
  return (
    path.length > 0 &&
    path.length <= maxPathLength &&
    !/[\p{Cc}\p{Cf}]/u.test(path) &&
    !path.split(nativeSeparator).some((part) => part === ".." || part === ".")
  );
}

function privateRoot(path: string) {
  return path
    .split(nativeSeparator)
    .some((part) => part.startsWith(".") || isPrivateProjectRootPart(part));
}

function labelFrom(root: string, path: string) {
  const label = relative(root, path).split(sep).join("/");
  return label.length <= maxLabelLength && isProjectFileLabel(label) ? label : undefined;
}

function canonical(path: string) {
  try {
    const actual = realpathSync.native(path);
    // Reject aliases, including a canonical location changed during metadata checks.
    if (relative(path, actual) === "") return actual;
  } catch {
    // A vanished or inaccessible path is not usable evidence.
  }
}

/** Display evidence only: an engine-reported target, checked with metadata, never opened. */
export function projectCommandFileLabels(actions: unknown, cwd: string, workspace?: string) {
  if (!workspace || !Array.isArray(actions) || actions.length === 0) return [];
  if (!localAbsolute(workspace) || !plainPath(workspace) || !localAbsolute(cwd) || !plainPath(cwd))
    return [];
  if (privateRoot(workspace)) return [];
  // Walk with lstat before canonicalizing so an existing symlink/junction is
  // rejected without intentionally resolving its target. Cache checked directories
  // within this command only; this is display metadata, not a filesystem grant.
  const directories = new Map<string, boolean>();
  function isDirectory(path: string): boolean {
    const cached = directories.get(path);
    if (cached !== undefined) return cached;
    let safe = false;
    try {
      safe =
        (path === parse(path).root || isDirectory(dirname(path))) && lstatSync(path).isDirectory();
    } catch {
      // Missing/inaccessible directories are not evidence.
    }
    directories.set(path, safe);
    return safe;
  }
  const root = isDirectory(workspace) ? canonical(workspace) : undefined;
  if (!root || privateRoot(root)) return [];
  if (relative(root, cwd) !== "" && (!labelFrom(root, cwd) || !isDirectory(cwd) || !canonical(cwd)))
    return [];

  const labels = new Set<string>();
  const checked = new Set<string>();
  for (const action of actions.slice(0, maxActions) as unknown[]) {
    if (!action || typeof action !== "object" || Array.isArray(action)) continue;
    const { type, path, command, name } = action as Record<string, unknown>;
    if (type !== "read" || typeof command !== "string" || typeof name !== "string") continue;
    if (typeof path !== "string" || !plainPath(path) || /[\\/]$/.test(path)) continue;
    if (isAbsolute(path) ? !localAbsolute(path) : !isProjectFileLabel(path.split(sep).join("/")))
      continue;
    const candidate = resolve(cwd, path);
    const label = labelFrom(root, candidate);
    if (!label || checked.has(candidate)) continue;
    checked.add(candidate);
    if (!isDirectory(dirname(candidate))) continue;
    try {
      const stat = lstatSync(candidate);
      if (!stat.isFile() || stat.nlink !== 1) continue;
    } catch {
      continue;
    }
    const actual = canonical(candidate);
    const display = actual && labelFrom(root, actual);
    if (!display) continue;
    labels.add(display);
    if (labels.size === maxLabels) break;
  }
  return [...labels];
}
