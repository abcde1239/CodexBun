import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChooseWorktreeLocation, WorktreeLocation } from "@shared/git/worktreeLocation.ts";
import { acquireEnvironmentLock } from "../../platform/storage/fileLease.ts";
import { worktreeParentIdentity, type ResolveWorktreeParent } from "./worktreeParent.ts";

type Saved = WorktreeLocation & { identity: string | null };
const initial: Saved = { mode: "sibling", revision: "empty", path: null, identity: null };

export function createWorktreeLocationStore(userData: string, pick: () => Promise<string[]>) {
  const file = join(userData, "worktree-location.json");
  const managed = join(userData, "worktrees");
  async function load(): Promise<Saved> {
    let data: string;
    try {
      data = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return initial;
      throw error;
    }
    const value = JSON.parse(data) as Saved;
    if (
      !value ||
      typeof value.revision !== "string" ||
      !(
        (value.mode === "sibling" && value.path === null && value.identity === null) ||
        (((value.mode === "managed" && value.path === managed) || value.mode === "custom") &&
          typeof value.path === "string" &&
          typeof value.identity === "string")
      )
    )
      throw new Error("工作树位置设置无法读取。");
    return value;
  }
  function view({ mode, path, revision }: Saved): WorktreeLocation {
    return { mode, path, revision };
  }
  const read = async () => view(await load());
  async function choose(request: ChooseWorktreeLocation) {
    if (
      !request ||
      typeof request.revision !== "string" ||
      !["sibling", "managed", "custom"].includes(request.mode) ||
      Object.keys(request).some((key) => key !== "mode" && key !== "revision")
    )
      throw new Error("请选择有效的工作树位置。");
    const { mode, revision } = request;
    const assertRevision = async () => {
      if ((await load()).revision !== revision) throw new Error("工作树位置已更改，请刷新后再试。");
    };
    await assertRevision();
    let path: string | null = null;
    if (mode === "custom") {
      const paths = await pick();
      if (!paths.length) return read();
      if (paths.length !== 1) throw new Error("请选择一个现有父目录。");
      path = paths[0];
    } else if (mode === "managed") path = managed;

    const release = await acquireEnvironmentLock(file + ".lock");
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await assertRevision();
      if (mode === "managed") {
        await worktreeParentIdentity(userData);
        await mkdir(managed, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      }
      const identity = path === null ? null : await worktreeParentIdentity(path);
      const next = { mode, path, identity, revision: randomUUID() };
      await writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      await rename(temp, file);
      return view(next);
    } finally {
      try {
        await unlink(temp).catch(() => {});
      } finally {
        await release();
      }
    }
  }
  const resolveParent: ResolveWorktreeParent = async () => {
    const saved = await load();
    if (saved.path === null || saved.identity === null) return undefined;
    return { path: saved.path, identity: saved.identity, revision: saved.revision };
  };
  return { read, choose, resolveParent };
}
