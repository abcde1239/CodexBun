import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { GitHubPullRequestAction } from "@shared/git/githubPullRequests.ts";
import * as commands from "@host/platform/process/commandProcess.ts";
import {
  createProjectTools,
  type ConfirmBoundedGitMutation,
} from "@host/workspace/projects/projectTools.ts";

const baseRepository = { id: 101, full_name: "team/review" };
const fork = { id: 202, full_name: "contributor/review" };
const baseSha = "a".repeat(40);
const forkSha = "b".repeat(40);
const nextSha = "c".repeat(40);
const url = "https://github.com/team/review/pull/18";
const merge: GitHubPullRequestAction = { kind: "merge-pr", number: 18, url, strategy: "squash" };

let directory: string;
let tools: ReturnType<typeof createProjectTools> | undefined;
afterEach(async () => {
  await tools?.close();
  tools = undefined;
  vi.restoreAllMocks();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function runGit(directory: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    stdio: "pipe",
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}
const seed = repositorySeed((directory) => {
  const git = (...args: string[]) => runGit(directory, ...args);
  git("init", "--template=", "--initial-branch=feature/pr");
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
  git("remote", "add", "origin", "git@github.com:team/review.git");
  return git("rev-parse", "HEAD");
});
async function fixture() {
  directory = await realpath(await mkdtemp(join(tmpdir(), "codexbun-github-pr-")));
  const head = seed(directory);
  const git = (...args: string[]) => runGit(directory, ...args);
  const create: GitHubPullRequestAction = {
    kind: "create-pr",
    branch: "feature/pr",
    head,
    title: "--draft is part of the title",
    body: "First line\nSecond line",
    draft: true,
  };
  const owner = { path: directory, name: "review" };
  const confirm = vi.fn<ConfirmBoundedGitMutation>().mockResolvedValue(true);
  const file = join(tmpdir(), process.platform === "win32" ? "gh.exe" : "gh");
  vi.spyOn(commands, "installedCommand").mockResolvedValue(file);
  const server = {
    repo: { ...baseRepository, default_branch: "release" },
    baseSha,
    head,
    createdHead: head,
    pr: {
      id: 303,
      number: 18,
      html_url: url,
      state: "open",
      draft: false,
      merged: false,
      base: { ref: "release", sha: baseSha, repo: baseRepository },
      head: { ref: "topic", sha: forkSha, repo: fork },
    },
    mergeResult: { merged: true },
    conflict: false,
  };
  const run = vi.spyOn(commands, "runCommand").mockImplementation(async (_file, argv) => {
    const [, , , , method, endpoint] = argv;
    let data: unknown;
    if (method === "GET") {
      if (endpoint === "repos/team/review") data = server.repo;
      else if (endpoint === "repos/team/review/pulls/18") data = server.pr;
      else if (endpoint === "repos/team/review/git/ref/heads/release")
        data = { ref: "refs/heads/release", object: { type: "commit", sha: server.baseSha } };
      else if (endpoint === "repos/team/review/git/ref/heads/feature/pr")
        data = { ref: "refs/heads/feature/pr", object: { type: "commit", sha: server.head } };
    } else if (method === "POST" && endpoint === "repos/team/review/pulls") {
      data = {
        number: 19,
        draft: true,
        base: { ref: "release", sha: server.baseSha, repo: server.repo },
        head: { ref: "feature/pr", sha: server.createdHead, repo: server.repo },
      };
    } else if (method === "PUT" && endpoint === "repos/team/review/pulls/18/merge") {
      if (server.conflict)
        return {
          exitCode: 1,
          output: "gh: Pull Request is not mergeable (HTTP 405)",
          stdout: "",
          truncated: false,
        };
      data = server.mergeResult;
    }
    if (data === undefined) throw new Error(`Unexpected gh command: ${argv.join(" ")}`);
    return { exitCode: 0, output: "", stdout: JSON.stringify(data), truncated: false };
  });
  const project = createProjectTools({
    selectedProject: () => owner,
    isCurrent: () => true,
    isSelected: () => true,
    writeBlocked: () => false,
    reserveNavigation: () => () => {},
    savedStore: () => {
      throw new Error("Unexpected registry access");
    },
    readWorktreeActivity: () => ({ currentWorkspacePaths: [], activeWorkspacePaths: [] }),
    assertProjectRoot() {},
    assertSourceDirectory() {},
    confirmBoundedGitMutation: confirm,
  });
  tools = project;
  return {
    git,
    head,
    create,
    confirm,
    server,
    file,
    run,
    mutations: () => run.mock.calls.filter(([, argv]) => argv[4] !== "GET"),
    start: (action: GitHubPullRequestAction) =>
      project.handlers.startRepositoryAction({ workspacePath: owner.path, action }),
    async settled(id: string) {
      return vi.waitFor(
        () => {
          const result = project.handlers.getProjectOperation({ workspacePath: owner.path, id });
          expect(result.status).not.toBe("running");
          return result;
        },
        { timeout: 10_000 },
      );
    },
  };
}

test("creation approves the published local head and GitHub default base before posting a draft", async () => {
  const f = await fixture();
  f.confirm.mockImplementationOnce(async (_root, _title, details) => {
    expect(details).toContain(`team/review:release @ ${baseSha}`);
    expect(details).toContain(`team/review:feature/pr @ ${f.head}`);
    expect(details).toContain("草稿 PR");
    expect(f.mutations()).toHaveLength(0);
    return true;
  });
  const operation = (await f.start(f.create))!;
  expect(await f.settled(operation.id)).toMatchObject({
    status: "completed",
    output: expect.stringContaining("/pull/19"),
  });
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.run.mock.calls.filter(([, argv]) => argv[4] === "GET")).toHaveLength(6);
  expect(f.mutations()).toEqual([
    [
      f.file,
      [
        "api",
        "--hostname",
        "github.com",
        "--method",
        "POST",
        "repos/team/review/pulls",
        "--input",
        "-",
      ],
      expect.objectContaining({
        input: JSON.stringify({
          base: "release",
          head: "feature/pr",
          title: f.create.title,
          body: f.create.body,
          draft: true,
        }),
        env: expect.objectContaining({ GH_PROMPT_DISABLED: "1" }),
      }),
    ],
  ]);
}, 20_000);

test("approval denial and a moved branch prevent PR creation", async () => {
  const f = await fixture();
  f.confirm.mockResolvedValueOnce(false);
  expect(await f.start(f.create)).toBeNull();
  f.confirm.mockImplementationOnce(async () => {
    f.server.baseSha = nextSha;
    return true;
  });
  const operation = (await f.start(f.create))!;
  expect(await f.settled(operation.id)).toMatchObject({
    status: "failed",
    output: expect.stringContaining("已变化"),
  });
  expect(f.mutations()).toHaveLength(0);
  f.server.head = nextSha;
  await expect(f.start(f.create)).rejects.toThrow("请先推送");
  expect(f.confirm).toHaveBeenCalledTimes(2);
  expect(f.mutations()).toHaveLength(0);
}, 20_000);

test("a create receipt with a moved head reports the PR for inspection without a second write", async () => {
  const f = await fixture();
  f.server.createdHead = nextSha;
  const operation = (await f.start(f.create))!;
  const result = await f.settled(operation.id);
  expect(result.status).toBe("failed");
  expect(result.output).toContain("/pull/19");
  expect(result.output).toContain("与审批记录不一致");
  expect(f.mutations()).toHaveLength(1);
}, 20_000);

test("merge approves both repositories and uses the reviewed fork SHA and strategy on the server", async () => {
  const f = await fixture();
  f.confirm.mockImplementationOnce(async (_root, _title, details) => {
    expect(details).toContain(`team/review:release @ ${baseSha}`);
    expect(details).toContain(`contributor/review:topic @ ${forkSha}`);
    expect(details).toContain("#18（squash）");
    expect(f.mutations()).toHaveLength(0);
    return true;
  });
  const operation = (await f.start(merge))!;
  expect(await f.settled(operation.id)).toMatchObject({ status: "completed" });
  expect(f.mutations()).toEqual([
    [
      f.file,
      [
        "api",
        "--hostname",
        "github.com",
        "--method",
        "PUT",
        "repos/team/review/pulls/18/merge",
        "--input",
        "-",
      ],
      expect.objectContaining({ input: JSON.stringify({ sha: forkSha, merge_method: "squash" }) }),
    ],
  ]);
}, 20_000);

test.each(["remote", "PR head", "repository ID"])(
  "a changed %s invalidates merge approval",
  async (change) => {
    const f = await fixture();
    f.confirm.mockImplementationOnce(async () => {
      if (change === "remote")
        f.git("remote", "set-url", "origin", "https://github.com/team/other");
      else if (change === "PR head") f.server.pr.head.sha = nextSha;
      else f.server.repo.id++;
      return true;
    });
    const operation = (await f.start(merge))!;
    expect(await f.settled(operation.id)).toMatchObject({
      status: "failed",
      output: expect.stringContaining("已变化"),
    });
    expect(f.mutations()).toHaveLength(0);
  },
  20_000,
);

test("a mismatched link or draft fails before approval and an unconfirmed merge fails the operation", async () => {
  const f = await fixture();
  await expect(f.start({ ...merge, url: url.replace("team/", "other/") })).rejects.toThrow(
    "已变化",
  );
  f.server.pr.draft = true;
  await expect(f.start(merge)).rejects.toThrow("准备就绪");
  expect(f.confirm).not.toHaveBeenCalled();
  f.server.pr.draft = false;
  f.server.mergeResult.merged = false;
  const operation = (await f.start(merge))!;
  expect(await f.settled(operation.id)).toMatchObject({
    status: "failed",
    output: expect.stringContaining("未确认合并"),
  });
}, 20_000);

test("a GitHub merge conflict fails after one guarded request and never pushes or retries", async () => {
  const f = await fixture();
  f.server.conflict = true;
  const operation = (await f.start(merge))!;
  expect(await f.settled(operation.id)).toMatchObject({ status: "failed" });
  expect(f.mutations().map(([, argv]) => argv.slice(4, 6))).toEqual([
    ["PUT", "repos/team/review/pulls/18/merge"],
  ]);
}, 20_000);
