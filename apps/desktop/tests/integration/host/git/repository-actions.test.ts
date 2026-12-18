import { afterEach, expect, test, vi } from "vite-plus/test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareRepositoryAction,
  projectRepositoryLabel,
  repositoryState,
} from "@host/tools/git/actions.ts";
import * as commands from "@host/platform/process/commandProcess.ts";
import { openRepo } from "@host/tools/git/repository.ts";
let root = "";
afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
});
function git(...args: string[]) {
  // Keep caller Git overrides and config out of the temporary repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", ["-C", root, ...args], {
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
test("creates and switches actual local branches, preserving bytes and refusing a changed confirmed head", async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-branches-")));
  git("init", "--template=", "--initial-branch=main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  await writeFile(join(root, "file.txt"), "first\n");
  git("add", "file.txt");
  git("commit", "-m", "first");
  const before = await repositoryState(root);
  const create = await prepareRepositoryAction(root, {
    kind: "create-branch",
    branch: "feature/example",
  });
  expect((await create.execute(new AbortController().signal, () => {})).exitCode).toBe(0);
  expect(git("branch", "--show-current")).toBe("feature/example");
  const stale = await prepareRepositoryAction(root, { kind: "checkout", branch: "main" });
  await writeFile(join(root, "file.txt"), "second\n");
  git("add", "file.txt");
  git("commit", "-m", "second");
  await expect(stale.execute(new AbortController().signal, () => {})).rejects.toThrow("变化");
  expect(await readFile(join(root, "file.txt"), "utf8")).toBe("second\n");
  expect(before.head).not.toBe((await repositoryState(root)).head);
}, 30000);
test("uses the approved remote OID for a lease and refuses a changed or missing tracking ref", async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-lease-")));
  git("init", "--template=", "--initial-branch=main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "--allow-empty", "-m", "original");
  const old = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-m", "replacement");
  const next = git("rev-parse", "HEAD");
  git("remote", "add", "origin", "https://example.invalid/team/repo");
  const action = { kind: "push-with-lease", branch: "main", remote: "origin" } as const;
  await expect(prepareRepositoryAction(root, action)).rejects.toThrow("先获取");
  const tracking = "refs/remotes/origin/main";
  git("update-ref", tracking, old);
  const prepared = await prepareRepositoryAction(root, action);
  expect(prepared.details).toContain(old);
  const run = vi
    .spyOn(commands, "runCommand")
    .mockResolvedValue({ exitCode: 0, output: "", stdout: "", truncated: false });
  const execute = () => prepared.execute(new AbortController().signal, () => {});
  await execute();
  expect(run.mock.calls[0][1].slice(-3)).toEqual([
    "--force-with-lease=refs/heads/main:" + old,
    "https://example.invalid/team/repo",
    next + ":refs/heads/main",
  ]);
  git("update-ref", tracking, next);
  await expect(execute()).rejects.toThrow("远端记录已变化");
  expect(run).toHaveBeenCalledTimes(1);
}, 30000);

test("resolves a single pushurl before confirmation and rechecks it before either kind of push", async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-push-target-")));
  git("init", "--template=", "--initial-branch=main");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "initial",
  );
  const upstream = "https://example.invalid/upstream/repo";
  const fork = "https://example.invalid/contributor/repo";
  git("remote", "add", "origin", upstream);
  git("remote", "set-url", "--push", "origin", fork);
  const head = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", head);
  expect(await openRepo(root)).not.toBeNull();
  const push = { kind: "push", branch: "main", remote: "origin" } as const;
  const lease = { ...push, kind: "push-with-lease" } as const;
  const run = vi.spyOn(commands, "runCommand").mockResolvedValue({
    exitCode: 0,
    output: "",
    stdout: "",
    truncated: false,
  });
  const prepared = await prepareRepositoryAction(root, push);
  expect(prepared.details).toContain(fork);
  await prepared.execute(new AbortController().signal, () => {});
  expect(run.mock.calls[0][1].slice(-2)).toEqual([fork, head + ":refs/heads/main"]);
  await expect(prepareRepositoryAction(root, lease)).rejects.toThrow("租约");
  git("remote", "set-url", "--push", "origin", upstream);
  await expect(prepared.execute(new AbortController().signal, () => {})).rejects.toThrow("变化");
  const reviewedLease = await prepareRepositoryAction(root, lease);
  git("remote", "set-url", "--add", "--push", "origin", fork);
  await expect(reviewedLease.execute(new AbortController().signal, () => {})).rejects.toThrow(
    "多个",
  );
  await expect(prepareRepositoryAction(root, push)).rejects.toThrow("多个");
  git("config", "--replace-all", "remote.origin.pushurl", "file:///repo");
  await expect(prepareRepositoryAction(root, push)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);

  // Keep the configured SSH home-relative path intact at both boundaries.
  const sshTarget = "git@example.invalid:contributor/repo";
  vi.spyOn(commands, "installedCommand").mockResolvedValue("fixture-ssh");
  git("remote", "set-url", "--push", "origin", sshTarget);
  const sshPush = await prepareRepositoryAction(root, push);
  expect(sshPush.details).toContain(sshTarget);
  await sshPush.execute(new AbortController().signal, () => {});
  expect(run.mock.lastCall?.[1].slice(-2)).toEqual([sshTarget, head + ":refs/heads/main"]);
  expect(run.mock.lastCall?.[2].env?.GIT_SSH).toBe("fixture-ssh");
}, 60000);

test("reads only the origin repository label even before the first commit", async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-origin-")));
  git("init", "--template=");
  git("remote", "add", "origin", "git@example.invalid:team/project.git");
  await expect(projectRepositoryLabel(root)).resolves.toBe("team/project");
  git("remote", "set-url", "origin", "https://user:secret@example.invalid/team/project.git");
  await expect(projectRepositoryLabel(root)).rejects.toThrow();
});
