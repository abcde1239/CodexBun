import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { excludeWindowsReparse, physical } from "./unstage.ts";

const invalid = () => new Error("请选择项目和 Git 管理目录之外的本机物理目录。");

export async function worktreeParentIdentity(path: string, project?: string, explicit = true) {
  if (
    typeof path !== "string" ||
    path.length > 460 ||
    !isAbsolute(path) ||
    resolve(path) !== path ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path) ||
    (explicit && process.platform === "win32" && !/^[A-Za-z]:\\/.test(path))
  )
    throw invalid();
  if (project) {
    const rel = relative(project, path);
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) throw invalid();
  }
  const checked = new Set<string>();
  const identity: string[][] = [];
  for (let current = path; ; current = dirname(current)) {
    if (/^\.git$/i.test(basename(current))) throw invalid();
    const stat = await physical(current, "dir", checked);
    if (!stat || stat.ino === 0n) throw invalid();
    identity.push([stat.dev.toString(), stat.ino.toString(), stat.birthtimeNs.toString()]);
    if (dirname(current) === current) break;
  }
  await excludeWindowsReparse(checked);
  // A picker can target another repository, including a linked checkout with a .git file.
  if (explicit)
    for (const current of checked) {
      if (
        await lstat(join(current, ".git")).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        })
      )
        throw invalid();
    }
  return JSON.stringify(identity);
}

export type WorktreeParent = { path: string; identity: string; revision: string };
export type ResolveWorktreeParent = () => Promise<WorktreeParent | undefined>;

// The Windows desktop runs on Bun. Hold directory handles across reservation and
// checkout so an ancestor or the reserved leaf cannot be renamed after validation.
export async function withWorktreeDirectories<T>(
  parent: string,
  write: (hold: (path: string) => void) => Promise<T>,
) {
  if (process.platform !== "win32" || typeof Bun === "undefined") return write(() => {});
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  const handles: bigint[] = [];
  function hold(path: string) {
    const name = Buffer.from(path + "\0", "utf16le");
    // FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES, shared reads, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
    const handle = BigInt(
      kernel.symbols.CreateFileW(ptr(name), 0x81, 1, null, 3, 0x02200000, null),
    );
    if (!handle || handle === 0xffffffffffffffffn) throw invalid();
    handles.push(handle);
  }
  try {
    const chain = [];
    for (let dir = parent; dirname(dir) !== dir; dir = dirname(dir)) chain.push(dir);
    for (const dir of chain.reverse()) hold(dir);
    return await write(hold);
  } finally {
    for (const handle of handles.reverse()) kernel.symbols.CloseHandle(handle);
    kernel.close();
  }
}
