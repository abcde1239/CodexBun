import { readdir, realpath, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { CodexCliNotFoundError, resolvePathCodexCommand } from "./launchCommand.ts";

const releaseName = /^(?:retired-)?\d+\.\d+\.\d+-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

async function unused(tree: string) {
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  const handles: bigint[] = [];
  async function reserve(folder: string): Promise<boolean> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!(await reserve(path))) return false;
      } else {
        if (!entry.isFile()) return false;
        // No sharing, write access: a mapped executable/DLL or an open resource vetoes
        // retirement. Hold all handles until the entire tree has been checked.
        const name = Buffer.from(path + "\0", "utf16le");
        const raw = kernel.symbols.CreateFileW(ptr(name), 0xc0000000, 0, null, 3, 0x80, null);
        const handle = BigInt(raw);
        if (!handle || handle === 0xffffffffffffffffn) return false;
        handles.push(handle);
      }
    }
    return true;
  }
  try {
    return await reserve(tree);
  } finally {
    for (const handle of handles) kernel.symbols.CloseHandle(handle);
    kernel.close();
  }
}

export async function pruneReleases(
  userData: string,
  keep: (string | null)[],
  protectedBinaries: readonly string[],
) {
  if (process.platform !== "win32" || typeof Bun === "undefined") return;
  const paths = [...protectedBinaries];
  try {
    const command = resolvePathCodexCommand();
    paths.push(command.file, ...command.prefix);
  } catch (error) {
    if (!(error instanceof CodexCliNotFoundError)) return;
  }
  const expected = join(await realpath(userData), "codex-cli-updater", "versions");
  const root = await realpath(expected);
  if (relative(expected, root)) return;
  for (const path of paths) {
    if (!isAbsolute(path)) return;
    const rel = relative(root, await realpath(path).catch(() => path));
    if (rel && !isAbsolute(rel) && !rel.startsWith(".." + sep)) keep.push(rel.split(sep)[0]!);
  }
  const protectedNames = new Set(keep.map((name) => name?.toLowerCase()));
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !releaseName.test(entry.name) ||
      protectedNames.has(entry.name.toLowerCase())
    )
      continue;
    const tree = join(root, entry.name);
    const destination = entry.name.startsWith("retired-")
      ? tree
      : join(root, "retired-" + entry.name);
    // A sharing violation, insufficient access or interference leaves the release for a future start.
    try {
      if (relative(tree, await realpath(tree)) || !(await unused(tree))) continue;
      if (tree !== destination) {
        await rename(tree, destination);
        // Windows can rename a directory containing a mapped executable. Recheck
        // after detaching the path to catch a process that opened it during the rename.
        if (!(await unused(destination))) {
          await rename(destination, tree);
          continue;
        }
      }
      await rm(destination, { recursive: true, force: true });
    } catch {
      // A subsequent fresh host retries intact or already-retired directories.
    }
  }
}
