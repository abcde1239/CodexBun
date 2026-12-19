import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

const execute = promisify(execFile);
const cli = resolve("apps/desktop/scripts/isolated-task.ts");
const bun = process.env.CODEXBUN_ISOLATION_TEST_BUN ?? "bun";
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
);
let root: string, repo: string, runs: string, parent: string;

function git(directory: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd: directory,
    env: {
      ...cleanEnv,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

beforeEach(async () => {
  parent = await realpath(process.env.CODEXBUN_ISOLATION_TEST_ROOT ?? tmpdir());
  root = await mkdtemp(join(parent, "codexbun-isolated-fixture-"));
  repo = join(root, "source");
  runs = join(root, "runs");
  await mkdir(repo);
  await mkdir(runs);
  git(repo, "init", "-b", "main", "--template=");
  git(repo, "config", "core.autocrlf", "false");
  await mkdir(join(repo, "nested"));
  for (const path of ["one.txt", "two.txt", "nested/three.txt"])
    await writeFile(join(repo, path), `base ${path}\n`);
  git(repo, "add", "--", ".");
  // The only commit is data in this fresh disposable repository.
  const tree = git(repo, "write-tree").trim();
  const base = git(repo, "commit-tree", tree, "-m", "synthetic baseline").trim();
  git(repo, "update-ref", "refs/heads/main", base);
}, 20_000);

afterEach(async () => {
  if (root && dirname(root) === parent && (await realpath(root)) === root)
    await rm(root, { recursive: true, force: true });
});

type Result = { id: string; worktree: string; applied: string[] };
async function cliCall(args: string[], env: NodeJS.ProcessEnv = cleanEnv) {
  return execute(bun, [cli, ...args], { env, timeout: 90_000, windowsHide: true });
}
async function run(paths: string[], code: string, env?: NodeJS.ProcessEnv) {
  const { stdout, stderr } = await cliCall(
    ["run", repo, runs, ...paths, "--", process.execPath, "-e", code],
    env,
  );
  return { ...(JSON.parse(stdout) as Result), stderr };
}
const compensate = (task: Result, path: string) => cliCall(["compensate", runs, task.id, path]);
const text = (task: Result, path: string) => readFile(join(task.worktree, path), "utf8");
const propose = (...paths: string[]) =>
  `console.log(JSON.stringify(${JSON.stringify(paths.map((path) => ({ path, text: `task ${path}\n` })))}))`;
const readJournal = (task: Result) => readdir(join(runs, task.id));

test("real CLI launches an argv command in a detached checkout without copying or changing source staged and dirty bytes", async () => {
  await writeFile(join(repo, "one.txt"), "user staged\n");
  git(repo, "add", "one.txt");
  await writeFile(join(repo, "one.txt"), "user unstaged too\n");
  await writeFile(join(repo, "untracked.txt"), "user untracked\n");
  const before = await readFile(join(repo, ".git", "index"));
  const task = await run(
    [],
    `
    const fs = require('fs');
    if (process.env.GIT_INDEX_FILE || fs.existsSync('untracked.txt') || fs.readFileSync('one.txt','utf8') !== 'base one.txt\\n') process.exit(4);
    fs.writeFileSync('one.txt', 'direct write');
    console.log('agent output');
  `,
    { ...cleanEnv, GIT_INDEX_FILE: join(repo, ".git", "index") },
  );
  expect(task.stderr).toContain("agent output");
  expect(task.applied).toEqual([]);
  expect(await text(task, "one.txt")).toBe("direct write");
  expect(git(task.worktree, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("HEAD");
  expect(await readFile(join(repo, ".git", "index"))).toEqual(before);
  expect(git(repo, "show", ":one.txt")).toBe("user staged\n");
  expect(await readFile(join(repo, "one.txt"), "utf8")).toBe("user unstaged too\n");
  expect(await readFile(join(repo, "untracked.txt"), "utf8")).toBe("user untracked\n");
  await expect(compensate(task, "one.txt")).rejects.toMatchObject({ code: 1 });
}, 100_000);

test.skipIf(process.platform !== "win32")(
  "compensates exactly the selected host-applied file once and preserves another task file and a user-staged path",
  async () => {
    const task = await run(["one.txt", "two.txt"], propose("one.txt", "two.txt"));
    expect(task.applied).toEqual(["one.txt", "two.txt"]);
    await writeFile(join(task.worktree, "nested", "three.txt"), "staged in task by user\n");
    git(task.worktree, "add", "nested/three.txt");
    const gitdir = git(task.worktree, "rev-parse", "--absolute-git-dir").trim();
    const index = await readFile(join(gitdir, "index"));
    expect(JSON.parse((await compensate(task, "one.txt")).stdout)).toMatchObject({
      compensated: "one.txt",
    });
    expect(await text(task, "one.txt")).toBe("base one.txt\n");
    expect(await text(task, "two.txt")).toBe("task two.txt\n");
    expect(await readFile(join(gitdir, "index"))).toEqual(index);
    await expect(compensate(task, "one.txt")).rejects.toMatchObject({ code: 1 });
  },
  200_000,
);

test.skipIf(process.platform !== "win32")(
  "fails closed on edited, staged, hard-linked, or redirected files and verifies before bytes independently",
  async () => {
    const task = await run(
      ["one.txt", "two.txt", "nested/three.txt"],
      propose("one.txt", "two.txt", "nested/three.txt"),
    );
    const journal = join(
      runs,
      task.id,
      `${createHash("sha256").update("one.txt").digest("hex")}.before.json`,
    );
    const originalJournal = await readFile(journal);
    await writeFile(
      journal,
      JSON.stringify({
        path: "one.txt",
        bytes: Buffer.from("tampered original").toString("base64"),
      }),
    );
    await expect(compensate(task, "one.txt")).rejects.toMatchObject({ code: 1 });
    expect(await text(task, "one.txt")).toBe("task one.txt\n");
    await writeFile(journal, originalJournal);
    await writeFile(join(task.worktree, "one.txt"), "later author\n");
    await expect(compensate(task, "one.txt")).rejects.toMatchObject({ code: 1 });
    expect(await text(task, "one.txt")).toBe("later author\n");
    const linked = join(root, "outside-link.txt");
    await link(join(task.worktree, "two.txt"), linked);
    await expect(compensate(task, "two.txt")).rejects.toMatchObject({ code: 1 });
    expect(await readFile(linked, "utf8")).toBe("task two.txt\n");
    await unlink(linked);
    git(task.worktree, "add", "two.txt");
    await expect(compensate(task, "two.txt")).rejects.toMatchObject({ code: 1 });
    expect(git(task.worktree, "show", ":two.txt")).toBe("task two.txt\n");
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "three.txt"), "outside\n");
    await rename(join(task.worktree, "nested"), join(task.worktree, "moved"));
    await symlink(outside, join(task.worktree, "nested"), "junction");
    await expect(compensate(task, "nested/three.txt")).rejects.toMatchObject({ code: 1 });
    expect(await readFile(join(outside, "three.txt"), "utf8")).toBe("outside\n");
  },
  200_000,
);

test.skipIf(process.platform !== "win32")(
  "byte-identical and failed proposals mint no ownership",
  async () => {
    const noOp = await run(
      ["one.txt"],
      `console.log('[{"path":"one.txt","text":"base one.txt\\\\n"}]')`,
    );
    expect(noOp.applied).toEqual([]);
    expect(await readJournal(noOp)).toHaveLength(2);
    await expect(
      run(["one.txt"], `${propose("one.txt")}; process.exitCode = 5`),
    ).rejects.toMatchObject({ code: 1 });
    for (const id of (await readdir(runs)).filter((id) => id !== noOp.id)) {
      const paths = await readdir(join(runs, id));
      expect(paths.some((path) => path.endsWith(".after.json"))).toBe(false);
    }
  },
  200_000,
);

test.skipIf(process.platform !== "win32")(
  "preflights all proposed files before touching the first",
  async () => {
    const failure = await run(
      ["one.txt", "two.txt"],
      `require('fs').writeFileSync('two.txt','later author'); ${propose("one.txt", "two.txt")}`,
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 1, stdout: expect.any(String) });
    const result = JSON.parse((failure as { stdout: string }).stdout) as Result;
    expect(result).toMatchObject({ status: "failed", phase: "preflight", applied: [] });
    expect(await text(result, "one.txt")).toBe("base one.txt\n");
    expect(await text(result, "two.txt")).toBe("later author");
    expect((await readJournal(result)).sort()).toEqual(["source-worktree-task", "task.json"]);
  },
  200_000,
);

test.skipIf(process.platform !== "win32")(
  "a later writer after preflight is preserved and earlier receipts are reported as partial",
  async () => {
    const name = `${createHash("sha256").update("one.txt").digest("hex")}.before.json`;
    const monitor = `
    const fs = require('fs'); const until = Date.now() + 45000;
    const timer = setInterval(() => {
      if (fs.existsSync('../${name}')) {
        try { fs.writeFileSync('two.txt','later author'); clearInterval(timer); } catch {}
      }
      if (Date.now() > until) clearInterval(timer);
    }, 2);
  `;
    const failure = await run(
      ["one.txt", "two.txt"],
      `
    const watcher = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(monitor)}], {
      stdio: 'ignore', detached: true, windowsHide: true,
    });
    watcher.unref();
    ${propose("one.txt", "two.txt")}
  `,
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 1, stdout: expect.any(String) });
    const result = JSON.parse((failure as { stdout: string }).stdout) as Result;
    expect(result).toMatchObject({ status: "partial", phase: "apply", applied: ["one.txt"] });
    expect(await text(result, "two.txt")).toBe("later author");
    await compensate(result, "one.txt");
    expect(await text(result, "one.txt")).toBe("base one.txt\n");
    expect(await text(result, "two.txt")).toBe("later author");
  },
  200_000,
);
