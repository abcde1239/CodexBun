import { dirname } from "node:path";
import { openRepo } from "./repository.ts";
import { runGit } from "./process.ts";
import {
  commandEnvironment,
  installedCommand,
  runCommand,
} from "../../platform/process/commandProcess.ts";
import { prepareGitHubPullRequestAction } from "./githubPullRequests.ts";
import type {
  RepositoryState,
  RepositoryAction,
  GitHubDetail,
  GitHubEntry,
} from "@shared/settings/programming.ts";

const ref = (value: string) =>
  typeof value === "string" &&
  /^(?![-./])(?!.*(?:\.\.|@\{|\/\/|\.lock(?:\/|$)))[A-Za-z0-9_./-]{1,180}$/.test(value) &&
  !/[/.]$/.test(value);
export function transportUrl(value: string) {
  if (typeof value !== "string" || value.length > 2048 || /[\s\p{Cc}\p{Cf}]/u.test(value))
    throw new Error("远端地址无效。");
  const normalized = /^git@[^:]+:[^/]/.test(value)
    ? value.replace(/^git@([^:]+):/, "ssh://git@$1/")
    : value;
  const url = new URL(normalized);
  if (
    !["https:", "ssh:"].includes(url.protocol) ||
    !url.hostname ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === "https:" && url.username)
  )
    throw new Error("仅支持无内嵌凭据的 HTTPS 或 SSH 仓库地址。");
  return url.href;
}
// Preserve home-relative SCP syntax for Git itself and the confirmation shown to the user.
export function transportTarget(value: string) {
  const url = transportUrl(value);
  if (!value.startsWith("git@")) return url;
  if (!/^git@[\w.-]+:[^/]/.test(value)) throw new Error("远端 SSH 地址无效。");
  return value;
}
async function repoFor(cwd: string, signal?: AbortSignal) {
  const repo = await openRepo(cwd, signal);
  if (!repo) throw new Error("当前项目不是 Git 仓库。");
  return repo;
}
async function read(cwd: string, args: string[], limit = 262144, signal?: AbortSignal) {
  const repo = await repoFor(cwd, signal);
  const result = await runGit(repo.file, [...repo.args, ...args], limit, false, { signal });
  if (result.truncated) throw new Error("Git 结果过大，请缩小范围。");
  return result.bytes.toString("utf8").trimEnd();
}
export async function projectRepositoryLabel(cwd: string) {
  const origin = await read(cwd, ["config", "--local", "--get", "remote.origin.url"], 4096);
  const path = new URL(transportUrl(origin)).pathname.slice(1).replace(/\.git$/, "");
  return /^[\w.-]+(?:\/[\w.-]+)+$/.test(path) ? path : null;
}
async function inspectRepository(cwd: string, action?: RepositoryAction, signal?: AbortSignal) {
  const repo = await repoFor(cwd, signal);
  const result = await runGit(
    repo.file,
    [...repo.args, "config", "--null", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"],
    65536,
    true,
    { signal },
  );
  if (result.truncated) throw new Error("远端配置过大，无法核对地址。");
  const records = result.bytes
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf("\n");
      return { key: entry.slice(0, at), value: entry.slice(at + 1) };
    });
  const remotes = records
    .filter(({ key }) => key.endsWith(".url"))
    .map(({ key, value }) => ({ name: key.slice(7, -4), url: transportUrl(value) }));
  if (new Set(remotes.map((r) => r.name)).size !== remotes.length)
    throw new Error("远端具有多个地址，请先整理 Git 配置。");
  let target: string | undefined;
  if (
    action?.kind === "fetch" ||
    action?.kind === "pull" ||
    action?.kind === "push" ||
    action?.kind === "push-with-lease"
  ) {
    if (typeof action.remote !== "string" || !action.remote) throw new Error("请选择有效的远端。");
    const prefix = `remote.${action.remote}.`;
    const fetch = records.find(({ key }) => key === prefix + "url")?.value;
    if (!fetch) throw new Error("远端已变化，请刷新。");
    let selected = fetch;
    if (action.kind === "push" || action.kind === "push-with-lease") {
      const urls = records.filter(({ key }) => key === prefix + "pushurl");
      if (urls.length > 1) throw new Error("远端具有多个推送地址，请先整理 Git 配置。");
      selected = urls[0]?.value ?? fetch;
      if (action.kind === "push-with-lease" && selected !== fetch)
        throw new Error("推送地址与获取地址不同，无法用当前跟踪记录进行租约推送。");
    }
    target = transportTarget(selected);
  }
  const readState = (args: string[]) => read(cwd, args, undefined, signal);
  const state: RepositoryState = {
    branch: await readState(["branch", "--show-current"]),
    head: await readState(["rev-parse", "--verify", "HEAD"]),
    branches: (await readState(["for-each-ref", "--format=%(refname:short)", "refs/heads"]))
      .split("\n")
      .filter(Boolean),
    remotes,
  };
  return { state, target };
}
export async function repositoryState(cwd: string, signal?: AbortSignal): Promise<RepositoryState> {
  return (await inspectRepository(cwd, undefined, signal)).state;
}
export async function prepareRepositoryAction(
  cwd: string,
  action: RepositoryAction,
  signal?: AbortSignal,
) {
  if (action?.kind === "create-pr" || action?.kind === "merge-pr")
    return prepareGitHubPullRequestAction(
      cwd,
      action,
      (readSignal) => githubTarget(cwd, readSignal),
      signal,
    );
  if (
    !action ||
    ![
      "fetch",
      "pull",
      "push",
      "push-with-lease",
      "checkout",
      "create-branch",
      "checkout-pr",
    ].includes(action.kind)
  )
    throw new Error("不支持的 Git 操作。");
  if (action.kind !== "checkout-pr" && !ref(action.branch)) throw new Error("分支名无效。");
  const snapshot = await inspectRepository(cwd, action, signal);
  const { state, target } = snapshot;
  const repo = await repoFor(cwd, signal);
  const env: NodeJS.ProcessEnv = {
    ...commandEnvironment(),
    PATH: dirname(repo.file),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https:ssh",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  // Only explicitly selected trusted transports. Repository hooks, filters, URL rewrites and helpers were checked by openRepo.
  const args = [
    ...repo.args,
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.https.allow=always",
    "-c",
    "protocol.ssh.allow=always",
    "-c",
    "credential.helper=manager",
    "-c",
    "fetch.recurseSubmodules=false",
    "-c",
    "submodule.recurse=false",
  ];
  const remote =
    "remote" in action ? state.remotes.find((r) => r.name === action.remote) : undefined;
  if (target?.startsWith("ssh:") || target?.startsWith("git@")) {
    env.GIT_SSH = await installedCommand(cwd, "ssh");
    env.GIT_SSH_VARIANT = "ssh";
  }
  async function readLease(signal?: AbortSignal) {
    if (action.kind !== "push-with-lease") return undefined;
    if (!remote || !ref(remote.name) || action.branch !== state.branch)
      throw new Error("租约推送需要有效远端和当前分支。");
    const tracking = "refs/remotes/" + remote.name + "/" + action.branch;
    const oid = await read(cwd, ["show-ref", "--verify", "--hash", tracking], 256, signal).catch(
      () => {
        signal?.throwIfAborted();
        return "";
      },
    );
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid))
      throw new Error("请先获取当前分支的远端记录，再进行租约推送。");
    return oid;
  }
  const lease = await readLease(signal);
  const fingerprint = JSON.stringify(snapshot);
  const details = `${action.kind}\n分支：${"branch" in action ? action.branch : "PR #" + action.number}${target ? "\n远端：" + target : ""}\n提交：${state.head}`;
  return {
    details: lease ? details + "\n将替换远端分支历史，预期远端提交：" + lease : details,
    async execute(this: void, signal: AbortSignal, output: (text: string) => void) {
      if (JSON.stringify(await inspectRepository(cwd, action, signal)) !== fingerprint)
        throw new Error("仓库已变化，请刷新后重新确认。");
      const run = (tail: string[]) =>
        runCommand(repo.file, [...args, ...tail], { cwd: dirname(repo.file), env, signal, output });
      const readCurrent = (args: string[]) => read(cwd, args, undefined, signal);
      if (action.kind === "push" || action.kind === "push-with-lease") {
        if (lease && (await readLease(signal)) !== lease)
          throw new Error("远端记录已变化，请重新确认。");
        if (action.branch !== state.branch) throw new Error("只能推送当前分支的已确认提交。");
        return run([
          "push",
          "--no-verify",
          "--porcelain",
          ...(lease ? ["--force-with-lease=refs/heads/" + action.branch + ":" + lease] : []),
          target!,
          `${state.head}:refs/heads/${action.branch}`,
        ]);
      }
      if (action.kind === "fetch" || action.kind === "pull") {
        if (!ref(remote!.name)) throw new Error("远端名称无效。");
        if (
          action.kind === "pull" &&
          (action.branch !== state.branch || (await readCurrent(["status", "--porcelain"])))
        )
          throw new Error("拉取要求当前分支且工作区干净。");
        const fetched = await run([
          "fetch",
          "--no-tags",
          "--no-recurse-submodules",
          target!,
          `refs/heads/${action.branch}:refs/remotes/${remote!.name}/${action.branch}`,
        ]);
        if (fetched.exitCode !== 0 || signal.aborted || action.kind === "fetch") return fetched;
        const oid = await readCurrent([
          "rev-parse",
          `refs/remotes/${remote!.name}/${action.branch}`,
        ]);
        const status = await readCurrent([
          "status",
          "--porcelain=v2",
          "--branch",
          "--no-ahead-behind",
        ]);
        const rows = status.split("\n");
        // HEAD can be unchanged after switching to another branch at the same commit.
        if (
          !rows.includes(`# branch.oid ${state.head}`) ||
          !rows.includes(`# branch.head ${state.branch}`) ||
          rows.some((row) => !row.startsWith("# branch."))
        )
          throw new Error("获取完成，但工作区已变化，未合并。");
        return run(["merge", "--ff-only", "--no-edit", oid]);
      }
      if (await readCurrent(["status", "--porcelain"]))
        throw new Error("工作区有未提交更改，请先提交或还原。");
      if (action.kind === "checkout-pr") {
        const gh = await installedCommand(cwd, "gh");
        const repository = await githubRepository(cwd, signal);
        if (!Number.isSafeInteger(action.number) || action.number < 1)
          throw new Error("PR 编号无效。");
        return runCommand(gh, ["pr", "checkout", String(action.number), "--repo", repository], {
          cwd,
          signal,
          output,
          env: {
            ...commandEnvironment(),
            PATH: dirname(repo.file),
            GIT_ALLOW_PROTOCOL: "https:ssh",
            ...(state.remotes.some((remote) => remote.url.startsWith("ssh:"))
              ? { GIT_SSH: await installedCommand(cwd, "ssh"), GIT_SSH_VARIANT: "ssh" }
              : {}),
            GH_PROMPT_DISABLED: "1",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
            GIT_CONFIG_COUNT: "4",
            GIT_CONFIG_KEY_0: "core.hooksPath",
            GIT_CONFIG_VALUE_0: process.platform === "win32" ? "NUL" : "/dev/null",
            GIT_CONFIG_KEY_1: "submodule.recurse",
            GIT_CONFIG_VALUE_1: "false",
            GIT_CONFIG_KEY_2: "fetch.recurseSubmodules",
            GIT_CONFIG_VALUE_2: "false",
            GIT_CONFIG_KEY_3: "core.fsmonitor",
            GIT_CONFIG_VALUE_3: "false",
          },
        });
      }
      return run(
        action.kind === "create-branch"
          ? ["switch", "--no-guess", "-c", action.branch]
          : ["switch", "--no-guess", action.branch],
      );
    },
  };
}
async function githubTarget(cwd: string, signal?: AbortSignal) {
  const state = await repositoryState(cwd, signal);
  const remote = state.remotes.find((r) => r.name === "origin") ?? state.remotes[0];
  if (!remote) throw new Error("请先配置 GitHub 远端。");
  const url = new URL(remote.url);
  const parts = url.pathname
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_.-]+$/.test(part)))
    throw new Error("无法识别 GitHub 仓库。");
  return {
    repository: `${url.hostname}/${parts.join("/")}`,
    remote,
    branch: state.branch,
    head: state.head,
  };
}
async function githubRepository(cwd: string, signal: AbortSignal) {
  return (await githubTarget(cwd, signal)).repository;
}
export async function githubEntries(
  cwd: string,
  kind: "issue" | "pr",
  signal: AbortSignal,
): Promise<GitHubEntry[]> {
  if (kind !== "issue" && kind !== "pr") throw new Error("无效的 GitHub 类型。");
  const result = await runCommand(
    await installedCommand(cwd, "gh"),
    [
      kind,
      "list",
      "--repo",
      await githubRepository(cwd, signal),
      "--limit",
      "50",
      "--json",
      "number,title,body,url",
    ],
    { cwd, signal, env: { ...commandEnvironment(), GH_PROMPT_DISABLED: "1" } },
  );
  if (result.exitCode !== 0 || result.truncated)
    throw new Error("无法读取 GitHub，请在终端运行 gh auth status 检查登录与仓库权限。");
  return JSON.parse(result.stdout);
}
export async function githubDetail(
  cwd: string,
  kind: "issue" | "pr",
  number: number,
  signal: AbortSignal,
): Promise<GitHubDetail> {
  if ((kind !== "issue" && kind !== "pr") || !Number.isSafeInteger(number) || number < 1)
    throw new Error("GitHub 编号无效。");
  const file = await installedCommand(cwd, "gh"),
    repository = await githubRepository(cwd, signal);
  const options = { cwd, signal, env: { ...commandEnvironment(), GH_PROMPT_DISABLED: "1" } };
  const result = await runCommand(
    file,
    [
      kind,
      "view",
      String(number),
      "--repo",
      repository,
      "--json",
      kind === "pr"
        ? "number,title,body,url,comments,state,isDraft"
        : "number,title,body,url,comments",
    ],
    options,
  );
  if (result.exitCode !== 0 || result.truncated) throw new Error("GitHub 内容读取失败或过大。");
  const data = JSON.parse(result.stdout);
  const diff =
    kind === "pr"
      ? await runCommand(
          file,
          ["pr", "diff", String(number), "--repo", repository, "--color=never"],
          options,
        )
      : undefined;
  return {
    ...data,
    ...(kind === "pr" &&
      ["OPEN", "CLOSED", "MERGED"].includes(data.state) &&
      typeof data.isDraft === "boolean" && {
        pullRequest: { state: data.state, isDraft: data.isDraft },
      }),
    comments: (data.comments ?? []).map((c: { author?: { login?: string }; body: string }) => ({
      author: c.author?.login ?? "用户",
      body: c.body,
    })),
    ...(diff && {
      diff:
        diff.exitCode === 0
          ? diff.output + (diff.truncated ? "\n…差异已截断" : "")
          : "差异读取失败。",
    }),
  };
}
