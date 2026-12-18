import {
  cpSync,
  lstatSync,
  readdirSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vite-plus/test";

// One private, unlinked repository per suite. Never copy an enrolled worktree:
// its .git file and admin entries contain absolute paths to the original checkout.
export function repositorySeed<T>(populate: (root: string) => T) {
  let seed: { root: string; value: T } | undefined;
  afterAll(() => {
    if (seed) rmSync(seed.root, { recursive: true, force: true });
    seed = undefined;
  });
  return (destination: string): T => {
    if (
      existsSync(destination) &&
      (!lstatSync(destination).isDirectory() || readdirSync(destination).length)
    )
      throw new Error("Expected an empty fixture directory");
    if (!seed) {
      const root = mkdtempSync(join(realpathSync.native(tmpdir()), "codexbun-git-seed-"));
      try {
        const value = populate(root);
        if (
          !lstatSync(join(root, ".git")).isDirectory() ||
          existsSync(join(root, ".git", "worktrees"))
        )
          throw Error("Seed contains linked worktrees");
        seed = { root, value };
      } catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw error;
      }
    }
    // Physical copies, never hard links: tests modify indexes and refs in place.
    cpSync(seed.root, destination, { recursive: true, force: false, preserveTimestamps: true });
    return seed.value;
  };
}
