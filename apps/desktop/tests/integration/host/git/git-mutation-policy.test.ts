import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { assertNoRepositoryMutationHooks } from "@host/tools/git/mutationPolicy.ts";

describe("repository mutation hook policy", () => {
  let root: string;
  let admin: string;
  let hooks: string;

  beforeEach(async () => {
    root = realpathSync.native(await mkdtemp(join(tmpdir(), "codexbun-mutation-policy-")));
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
    );
    execFileSync("git", ["init", "--quiet", "--template="], {
      cwd: root,
      env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    admin = join(root, ".git");
    hooks = join(admin, "hooks");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("allows absent hooks and ordinary sample files", async () => {
    await expect(assertNoRepositoryMutationHooks(admin)).resolves.toBeUndefined();
    await mkdir(hooks);
    await writeFile(join(hooks, "pre-commit.sample"), "sample", { mode: 0o755 });
    await expect(assertNoRepositoryMutationHooks(admin)).resolves.toBeUndefined();
  });

  it.each(["HOOKSPATH = custom/hooks", 'hooksPath = ""', "hooksPath"])(
    "rejects local config with %s",
    async (setting) => {
      await appendFile(join(admin, "config"), `\n[CoRe]\n\t${setting}\n`);
      await expect(assertNoRepositoryMutationHooks(admin)).rejects.toThrow();
    },
  );

  it("rejects a non-sample hook", async () => {
    await mkdir(hooks);
    await writeFile(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await expect(assertNoRepositoryMutationHooks(admin)).rejects.toThrow();
  });

  it("rejects a linked hooks directory even if its target is empty", async () => {
    const target = join(root, "empty-hooks");
    await mkdir(target);
    await symlink(target, hooks, process.platform === "win32" ? "junction" : "dir");
    await expect(assertNoRepositoryMutationHooks(admin)).rejects.toThrow();
  });
});
