import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "vite-plus/test";
import { createWorktreeRecovery } from "@host/workspace/worktrees/worktreeRecovery.ts";

test("only enrolled, unshared idle checkouts are collected and remain restorable after restart", async () => {
  const temporary = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temporary, "codexbun-recovery-"));
  const repo = join(root, "repo"),
    managed = join(root, "user", "worktrees");
  const path = join(managed, "chat"),
    external = join(root, "external");
  let now = Date.now(),
    shared = true,
    idle = true;
  const host = () =>
    createWorktreeRecovery(
      join(root, "user"),
      () => idle,
      () => !shared,
      () => now,
      () => [repo, path, external, join(managed, "preexisting")],
    );
  function git(...args: string[]) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
    );
    execFileSync("git", args, {
      cwd: repo,
      env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: "pipe",
    });
  }
  try {
    mkdirSync(repo);
    mkdirSync(managed, { recursive: true });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "note"), "preserved");
    git("add", "note");
    git("-c", "user.name=Fixture", "-c", "user.email=f@example.invalid", "commit", "-qm", "base");
    git("worktree", "add", "-q", "--detach", path);
    git("worktree", "add", "-q", "--detach", external);
    git("worktree", "add", "-q", "--detach", join(managed, "preexisting"));
    const first = host(),
      second = host();
    expect((await first.state()).enabled).toBe(false);
    expect(existsSync(join(root, "user", "worktree-recovery"))).toBe(false);
    await first.enroll(repo, path);
    await first.enroll(repo, external);
    now += 61 * 86400000;
    expect((await first.collect()).collected).toBe(0);
    const policy = await first.setPolicy({ enabled: true, days: 90, revision: "initial" });
    await expect(
      second.setPolicy({ enabled: true, days: 30, revision: "initial" }),
    ).rejects.toThrow();
    expect(await first.collect()).toMatchObject({ collected: 0, skipped: 0 });
    await first.setPolicy({ ...policy, days: 60 });
    expect(await first.collect()).toMatchObject({ collected: 0, skipped: 1 });
    const legacy = { repo, path: join(managed, "preexisting") };
    expect((await first.state()).candidates).toEqual([]);
    await expect(first.adopt(legacy)).rejects.toThrow();
    shared = false;
    expect((await first.state()).candidates).toEqual([legacy]);
    await expect(first.adopt({ repo, path: external })).rejects.toThrow();
    await expect(first.adopt({ repo: external, path: legacy.path })).rejects.toThrow();
    expect((await first.adopt(legacy)).candidates).toEqual([]);
    idle = false;
    expect((await first.collect()).skipped).toBe(1);
    idle = true;
    second.enter(path);
    try {
      expect(await first.collect()).toMatchObject({
        collected: 0,
        skipped: 1,
        state: { snapshots: [] },
      });
    } finally {
      second.leave(path);
    }
    const policyWithCount = await first.setPolicy({ ...(await first.state()), keepRecent: 1 });
    const { enabled, days, revision } = policyWithCount;
    expect((await second.setPolicy({ enabled, days, revision })).keepRecent).toBe(1);
    now += 61 * 86400000;
    // Both trees are past the age threshold; protect the more recently enrolled one.
    const result = await first.collect();
    expect(result.collected).toBe(1);
    expect(result.state.snapshots).toHaveLength(1);
    expect(existsSync(path)).toBe(false);
    for (const other of [repo, external, join(managed, "preexisting")])
      expect(readFileSync(join(other, "note"), "utf8")).toBe("preserved");
    const restarted = host(),
      [row] = (await restarted.state()).snapshots;
    await restarted.setPolicy({ ...result.state, enabled: false });
    expect((await restarted.restore(row.id)).snapshots).toEqual([]);
    expect(readFileSync(join(path, "note"), "utf8")).toBe("preserved");
    await expect(restarted.restore(row.id)).rejects.toThrow();
    const current = await restarted.state();
    expect(current.keepRecent).toBe(1);
    await restarted.setPolicy({ ...current, enabled: true, keepRecent: 3 });
    now += 61 * 86400000;
    expect((await restarted.collect()).collected).toBe(0);
  } finally {
    if (
      dirname(root) === temporary &&
      basename(root).startsWith("codexbun-recovery-") &&
      realpathSync.native(root) === root
    ) {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60000);
