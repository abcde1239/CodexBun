import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import { checkLimits, checkText } from "@codexbun/mobile-protocol/checks";
import { isProjectFileLabel } from "../../platform/files/projectFiles.ts";

// An opt-in, declarative file at the exact workspace root. Never walked upward,
// enumerated, executed or written by the workbench.
export const projectCheckDefinitionFile = ".codexbun-checks.json";
const maxConfigBytes = 16 * 1024;
const maxChecks = 24;
const maxCachedProjects = 64;
const refreshMs = 15_000;
type ProjectDefinitions = { root: string; checks: CheckDefinition[] };

export type CheckDefinition = {
  id: string;
  label: string;
  cwd: string;
  command: string;
  scope?: string[];
  report?: "stdout-v1" | "tap";
};

export function checkRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function checkPath(value: unknown): value is string {
  return checkText(value, checkLimits.path) && isProjectFileLabel(value);
}

function definition(value: unknown): CheckDefinition | undefined {
  const entry = checkRecord(value);
  if (!entry) return;
  const { id, label, cwd = ".", command, scope, report } = entry;
  if (
    !checkText(id, checkLimits.id) ||
    !/^[a-zA-Z0-9_-]+$/.test(id) ||
    !checkText(label, checkLimits.label) ||
    (cwd !== "." && !checkPath(cwd)) ||
    !checkText(command, 4096)
  )
    return;
  let files: string[] | undefined;
  if (scope !== undefined) {
    if (
      !Array.isArray(scope) ||
      !scope.length ||
      scope.length > checkLimits.scope ||
      !scope.every(checkPath) ||
      new Set(scope).size !== scope.length
    )
      return;
    files = scope;
  }
  if (report !== undefined && (!files || (report !== "stdout-v1" && report !== "tap"))) return;
  return { id, label, cwd, command, scope: files, report };
}

export function workspaceCheckPath(path: string) {
  if (
    path.length > 2048 ||
    !isAbsolute(path) ||
    /[\p{Cc}\p{Cf}]/u.test(path) ||
    path
      .split(process.platform === "win32" ? /[\\/]/ : "/")
      .some((part) => part === "." || part === "..")
  )
    return;
  if (process.platform === "win32" ? !/^[A-Z]:[\\/]/i.test(path) : path.startsWith("//")) return;
  return normalize(path);
}

function readDefinitions(workspace: string): ProjectDefinitions | undefined {
  const file = join(workspace, projectCheckDefinitionFile);
  try {
    let fd: number | undefined;
    try {
      const before = lstatSync(file, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.size > maxConfigBytes) return;
      const root = realpathSync.native(workspace);
      if (relative(root, workspace) || relative(realpathSync.native(file), file)) return;
      fd = openSync(
        file,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
      const opened = fstatSync(fd, { bigint: true });
      if (
        !opened.isFile() ||
        opened.nlink !== 1n ||
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size > maxConfigBytes
      )
        return;
      const bytes = Buffer.alloc(Number(opened.size));
      if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return;
      const after = fstatSync(fd, { bigint: true });
      if (
        after.size !== opened.size ||
        after.ctimeNs !== opened.ctimeNs ||
        after.mtimeNs !== opened.mtimeNs
      )
        return;
      const parsed = checkRecord(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
      if (
        parsed?.version !== 1 ||
        !Array.isArray(parsed.checks) ||
        parsed.checks.length > maxChecks
      )
        return;
      const checks: CheckDefinition[] = [];
      for (const value of parsed.checks as unknown[]) {
        const check = definition(value);
        if (
          !check ||
          checks.some(
            (existing) =>
              existing.id === check.id ||
              (existing.cwd === check.cwd && existing.command === check.command),
          )
        )
          return;
        checks.push(check);
      }
      return {
        root,
        checks: checks.filter(({ cwd }) => {
          if (cwd === ".") return true;
          try {
            const dir = join(root, cwd);
            return !relative(realpathSync.native(dir), dir);
          } catch {
            return false;
          }
        }),
      };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  } catch {
    // Missing, malformed or unsafe configuration (including a close failure) is no opt-in.
    return;
  }
}

export function createProjectCheckDefinitions() {
  const definitions = new Map<string, { expiresAt: number; value?: ProjectDefinitions }>();
  return function prepare(workspace: string) {
    const path = workspaceCheckPath(workspace);
    if (!path) return;
    const now = performance.now();
    const hit = definitions.get(path);
    if (hit && hit.expiresAt > now) return hit.value;
    const value = readDefinitions(path);
    definitions.delete(path);
    if (definitions.size >= maxCachedProjects) definitions.delete(definitions.keys().next().value!);
    definitions.set(path, { value, expiresAt: now + refreshMs });
    return value;
  };
}

export function matchProjectCheck(
  project: ProjectDefinitions | undefined,
  cwd: string,
  command: string,
) {
  const workDir = workspaceCheckPath(cwd);
  if (!project || !workDir || !checkText(command, 4096)) return;
  const check = project.checks.find(
    (entry) => !relative(join(project.root, entry.cwd), workDir) && entry.command === command,
  );
  if (check) return { root: project.root, check };
}
