import { lstat, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import type { OutputFileReference } from "../../../shared/resources/contextReference.ts";

export const outputPathMaxLength = 1024;
export function isOutputPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= outputPathMaxLength &&
    !/[\\:<>"|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path) &&
    path
      .split("/")
      .every(
        (part) =>
          !!part &&
          !/[. ]$/.test(part) &&
          !/^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519))$/i.test(part) &&
          !/\.(?:pem|p12|pfx|key)$/i.test(part) &&
          !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(part),
      )
  );
}

// An absence check, not a lock: no files or directories are opened or created here.
export async function resolveOutputReference(
  workspace: string,
  output: OutputFileReference,
  owner: AbortSignal,
) {
  if (
    !output ||
    output.kind !== "new-file" ||
    !isOutputPath(output.path) ||
    Reflect.ownKeys(output).some((key) => key !== "kind" && key !== "path")
  )
    throw Error("Invalid local output reference");
  const { path, kind } = output;
  const parents = path.split("/").slice(0, -1);
  async function snapshot() {
    owner.throwIfAborted();
    const root = await realpath(workspace);
    let current = root;
    const identity: string[] = [];
    for (const part of ["", ...parents]) {
      current = join(current, part);
      const stat = await lstat(current, { bigint: true });
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        relative(current, await realpath(current))
      )
        throw Error("Unavailable output directory");
      identity.push(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`);
    }
    try {
      await lstat(join(root, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      owner.throwIfAborted();
      return { root, identity: identity.join("/") };
    }
    throw Error("Output path already exists");
  }
  const before = await snapshot();
  return {
    pointer: { root: before.root, path, kind },
    async valid() {
      const after = await snapshot().catch(() => null);
      return after !== null && after.root === before.root && after.identity === before.identity;
    },
  };
}
