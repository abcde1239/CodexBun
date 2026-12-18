import { expect, test } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";

// Worktree diff coverage cannot verify endpoint membership or committed patch isolation from dirty files.
test("reads only the selected project's exact changed file from validated commits", async () => {
  const temp = mkdtempSync(join(tmpdir(), "codexbun-comparison-patch-"));
  const cwd = realpathSync.native(temp);
  const workspace = createWindowWorkspace(async () => [cwd]);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(cwd, "missing-global-config"),
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env }).trim();
  const write = (path: string, contents: string) => writeFileSync(join(cwd, path), contents);
  const path = "[focus].txt";
  const child = `${path}/child.txt`;
  try {
    git("init", "--initial-branch=main");
    git("config", "user.name", "Patch Test");
    git("config", "user.email", "patch@example.invalid");
    git("config", "core.autocrlf", "false");
    write(path, "removed-from-commit\n");
    write("spacing.txt", "alpha beta\nkeep\nkeep\nkeep\nkeep\nkeep\nkeep\nkeep\nbefore\n");
    write("f.txt", "sibling-before\n");
    write("unrelated.txt", "unchanged-in-history\n");
    git("add", "-A");
    git("commit", "-m", "Base");
    const from = git("rev-parse", "HEAD");
    git("branch", "base");

    rmSync(join(cwd, path));
    mkdirSync(join(cwd, path));
    write(child, "committed-child\n");
    write("spacing.txt", "alpha   beta\nkeep\nkeep\nkeep\nkeep\nkeep\nkeep\nkeep\nafter\n");
    write("f.txt", "sibling-after\n");
    write("large.txt", "0123456789abcdef\n".repeat(16_384));
    git("add", "-A");
    git("commit", "-m", "Target");
    const to = git("rev-parse", "HEAD");

    write(child, "staged-child\n");
    git("add", "-A");
    write(child, "dirty-child\n");
    write("unrelated.txt", "unrelated-dirty-content\n");
    await workspace.selectWorkspace();

    const tip = { ref: "HEAD", oid: to };
    const selection = { base: { tip, commitOid: from }, head: { tip, commitOid: to } };
    const request = { workspacePath: cwd, selection, path };
    const patch = await workspace.getGitComparisonPatch(request);
    expect(patch.truncated).toBe(false);
    expect(patch.patch).toContain("-removed-from-commit");
    expect(patch.patch).not.toContain("sibling-after");
    expect(patch.patch).not.toContain("committed-child");
    expect(patch.patch).not.toContain("unrelated-dirty-content");

    const filtered = { ...selection, ignoreWhitespaceChanges: true };
    const stats = await workspace.getGitComparisonStats({
      workspacePath: cwd,
      selection: filtered,
    });
    expect(stats.files.find((f) => f.path === "spacing.txt")?.lines).toEqual({
      added: 1,
      removed: 1,
    });
    const filteredPatch = await workspace.getGitComparisonPatch({
      ...request,
      path: "spacing.txt",
      selection: filtered,
    });
    expect(filteredPatch.patch).toContain("+after");
    expect(filteredPatch.patch).not.toContain("+alpha   beta");
    const nested = await workspace.getGitComparisonPatch({ ...request, path: child });
    expect(nested.patch).toContain("+committed-child");
    expect(nested.patch).not.toContain("staged-child");
    expect(nested.patch).not.toContain("dirty-child");
    await expect(
      workspace.getGitComparisonPatch({ ...request, path: "large.txt" }),
    ).resolves.toEqual({
      patch: null,
      truncated: true,
    });
    for (const invalid of ["*.txt", "unrelated.txt"]) {
      await expect(workspace.getGitComparisonPatch({ ...request, path: invalid })).rejects.toThrow(
        "此文件不在当前比较的变更列表中。",
      );
    }
    await expect(
      workspace.getGitComparisonPatch({ ...request, workspacePath: tmpdir() }),
    ).rejects.toThrow("项目已切换");
    await expect(
      workspace.getGitComparisonPatch({
        ...request,
        selection: {
          ...selection,
          base: { tip: { ref: "refs/heads/base", oid: from }, commitOid: to },
        },
      }),
    ).rejects.toThrow("所选分支或提交已失效");

    git("commit", "-m", "Advance HEAD");
    await expect(workspace.getGitComparisonPatch(request)).rejects.toThrow("所选分支或提交已失效");
  } finally {
    try {
      await workspace.close();
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}, 60_000);
