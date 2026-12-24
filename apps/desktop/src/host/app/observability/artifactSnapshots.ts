import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { assessmentId, type ArtifactSnapshots } from "./assessment.ts";
import { invalidInput } from "./assessmentFields.ts";

// Only operator-supplied CLI arguments can select files. Never resolve a path
// from an export or editable assessment. Limit the batch to 16 x 16 MiB.
async function snapshot(path: string): Promise<string | undefined> {
  if (!path || /^[\\/]{2}/.test(path)) throw invalidInput();
  try {
    const initial = await lstat(path, { bigint: true });
    if (!initial.isFile() || initial.size > 16n * 1024n * 1024n) return;
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const digest = createHash("sha256");
      const buffer = Buffer.allocUnsafe(65536);
      let remaining = Number(initial.size);
      while (remaining > 0) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(remaining, buffer.length), null);
        if (!bytesRead) return;
        digest.update(buffer.subarray(0, bytesRead));
        remaining -= bytesRead;
      }
      for (const stat of [await file.stat({ bigint: true }), await lstat(path, { bigint: true })]) {
        if (
          !stat.isFile() ||
          stat.dev !== initial.dev ||
          stat.ino !== initial.ino ||
          stat.size !== initial.size ||
          stat.mtimeNs !== initial.mtimeNs ||
          stat.ctimeNs !== initial.ctimeNs
        )
          return;
      }
      return digest.digest("hex");
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

export async function readArtifactSnapshots(args: readonly string[]): Promise<ArtifactSnapshots> {
  if (args.length % 4 || args.length > 64) throw invalidInput();
  const snapshots = new Map<string, string | undefined>();
  for (let i = 0; i < args.length; i += 4) {
    const [flag, task, slot, path] = args.slice(i, i + 4);
    const key = `${task}:${slot}`.toLowerCase();
    if (
      flag !== "--artifact" ||
      !assessmentId.test(task) ||
      !assessmentId.test(slot) ||
      snapshots.has(key)
    )
      throw invalidInput();
    snapshots.set(key, await snapshot(path));
  }
  return snapshots;
}
