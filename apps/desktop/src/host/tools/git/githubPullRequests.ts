import { dirname } from "node:path";
import {
  gitHubBranchLimit,
  gitHubMergeStrategies,
  gitHubPullRequestBodyLimit,
  gitHubPullRequestTitleLimit,
  type GitHubPullRequestAction,
} from "@shared/git/githubPullRequests.ts";
import {
  commandEnvironment,
  installedCommand,
  runCommand,
} from "../../platform/process/commandProcess.ts";

type LocalTarget = {
  repository: string;
  remote: { name: string; url: string };
  branch: string;
  head: string;
};

const gitHubSlug = /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i;
const commit = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f\d]{40}$/.test(value);
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const unsafeText = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const changed = () => new Error("GitHub 仓库、分支或 PR 已变化，请刷新后重新确认。");

export function validPullRequestBranch(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= gitHubBranchLimit &&
    /^(?!-)(?!.*(?:\.\.|@\{))[\p{L}\p{N}_./-]+$/u.test(value) &&
    !value.endsWith(".") &&
    value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("无法核对 GitHub 返回的数据。");
  return value as Record<string, unknown>;
}

function identity(value: unknown) {
  const { id, full_name: name } = record(value);
  if (!positiveId(id) || typeof name !== "string" || !gitHubSlug.test(name))
    throw new Error("无法核对 GitHub 仓库身份。");
  return { id, name };
}

function pullRequestTip(value: unknown) {
  const { ref, sha, repo } = record(value);
  if (!validPullRequestBranch(ref) || !commit(sha)) throw new Error("无法核对 PR 分支和提交。");
  return { ref, sha, repo: identity(repo) };
}

function apiClient(file: string, host: string, signal: AbortSignal) {
  return async (method: "GET" | "POST" | "PUT", endpoint: string, body?: object) => {
    const result = await runCommand(
      file,
      ["api", "--hostname", host, "--method", method, endpoint, ...(body ? ["--input", "-"] : [])],
      {
        cwd: dirname(file),
        signal,
        timeoutMs: method === "GET" ? 8_000 : 30_000,
        env: { ...commandEnvironment(), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
        input: body && JSON.stringify(body),
      },
    );
    signal.throwIfAborted();
    if (result.exitCode !== 0 || result.truncated)
      throw new Error(
        method === "GET"
          ? "无法读取 GitHub，请核对 gh 登录、仓库权限和分支是否已推送。"
          : "GitHub 未确认操作成功，请核对 PR 状态、仓库权限和合并规则。",
      );
    return record(JSON.parse(result.stdout));
  };
}

function validateAction(action: GitHubPullRequestAction): GitHubPullRequestAction {
  if (action.kind === "merge-pr") {
    if (
      !positiveId(action.number) ||
      typeof action.url !== "string" ||
      action.url.length > 512 ||
      !gitHubMergeStrategies.includes(action.strategy)
    )
      throw new Error("PR 编号、链接或合并方式无效。");
    return { kind: action.kind, number: action.number, url: action.url, strategy: action.strategy };
  }
  const { branch, head, base, title, body, draft } = action;
  if (
    !validPullRequestBranch(branch) ||
    !commit(head) ||
    (base !== undefined && !validPullRequestBranch(base))
  )
    throw new Error("请选择有效的 PR 源分支与目标分支。");
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > gitHubPullRequestTitleLimit ||
    unsafeText.test(title) ||
    typeof body !== "string" ||
    body.length > gitHubPullRequestBodyLimit ||
    body.includes("\0") ||
    typeof draft !== "boolean"
  )
    throw new Error("PR 标题、说明或草稿选项无效。");
  return { kind: action.kind, branch, head, base, title: title.trim(), body, draft };
}

export async function prepareGitHubPullRequestAction(
  cwd: string,
  request: GitHubPullRequestAction,
  readTarget: (signal: AbortSignal) => Promise<LocalTarget>,
  prepareSignal = new AbortController().signal,
) {
  const action = validateAction(request);
  prepareSignal.throwIfAborted();
  const target = await readTarget(prepareSignal);
  const slash = target.repository.indexOf("/");
  const host = target.repository.slice(0, slash);
  const slug = target.repository.slice(slash + 1);
  if (
    !/^[a-z\d][a-z\d.-]{0,252}$/i.test(host) ||
    !gitHubSlug.test(slug) ||
    !/[a-z\d_-]/i.test(slug.split("/")[1]) ||
    new URL(target.remote.url).port
  )
    throw new Error("无法识别 GitHub 远端仓库。");
  if (
    action.kind === "create-pr" &&
    (action.branch !== target.branch || action.head !== target.head)
  )
    throw changed();
  const file = await installedCommand(cwd, "gh");
  const endpoint = `repos/${slug}`;
  type Api = ReturnType<typeof apiClient>;

  async function readRepository(api: Api) {
    const data = await api("GET", endpoint);
    const repo = identity(data);
    if (repo.name.toLowerCase() !== slug.toLowerCase()) throw changed();
    return { repo, defaultBranch: data.default_branch };
  }

  async function branchTip(api: Api, name: string) {
    const ref = `refs/heads/${name}`;
    const data = await api(
      "GET",
      `${endpoint}/git/ref/heads/${name.split("/").map(encodeURIComponent).join("/")}`,
    );
    const object = record(data.object);
    if (data.ref !== ref || object.type !== "commit" || !commit(object.sha))
      throw new Error("无法核对 GitHub 分支提交。");
    return { ref: name, sha: object.sha };
  }

  async function readCreation(
    api: Api,
    create: Extract<GitHubPullRequestAction, { kind: "create-pr" }>,
  ) {
    const { repo, defaultBranch } = await readRepository(api);
    const base = create.base ?? defaultBranch;
    if (!validPullRequestBranch(base) || base === create.branch)
      throw new Error("请选择与源分支不同的目标分支。");
    const [baseTip, headTip] = await Promise.all([
      branchTip(api, base),
      branchTip(api, create.branch),
    ]);
    if (headTip.sha !== create.head) throw new Error("GitHub 源分支与本地提交不一致，请先推送。");
    return { repo, base: baseTip, head: headTip };
  }

  async function readMerge(
    api: Api,
    merge: Extract<GitHubPullRequestAction, { kind: "merge-pr" }>,
  ) {
    const [{ repo }, data] = await Promise.all([
      readRepository(api),
      api("GET", `${endpoint}/pulls/${merge.number}`),
    ]);
    const base = pullRequestTip(data.base);
    const head = pullRequestTip(data.head);
    const url = `https://${host}/${repo.name}/pull/${merge.number}`;
    if (
      data.number !== merge.number ||
      !positiveId(data.id) ||
      data.html_url !== url ||
      merge.url !== url ||
      base.repo.id !== repo.id ||
      base.repo.name !== repo.name
    )
      throw changed();
    if (data.state !== "open" || data.draft !== false || data.merged !== false)
      throw new Error("仅可合并开放且已准备就绪的 PR。");
    return { id: data.id, base, head, url };
  }

  const preview = apiClient(file, host, prepareSignal);
  const readCurrent = (api: Api) =>
    action.kind === "create-pr" ? readCreation(api, action) : readMerge(api, action);
  const approved = await readCurrent(preview);
  function describeTip(tip: typeof approved.base) {
    const repo = "repo" in tip ? tip.repo.name : slug;
    return `${repo}:${tip.ref} @ ${tip.sha}`;
  }
  const bodyPreview =
    action.kind === "create-pr" && action.body.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
  const details = [
    "仓库：" + target.repository,
    "目标：" + describeTip(approved.base),
    "源：" + describeTip(approved.head),
    ...(action.kind === "create-pr"
      ? [
          `创建${action.draft ? "草稿" : ""} PR：${action.title}`,
          ...(bodyPreview
            ? [`说明：${bodyPreview.slice(0, 120)}${bodyPreview.length > 120 ? "…" : ""}`]
            : []),
        ]
      : [`合并 PR #${action.number}（${action.strategy}）`]),
  ].join("\n");
  const sameTarget = (current: LocalTarget) =>
    current.repository === target.repository &&
    current.remote.name === target.remote.name &&
    current.remote.url === target.remote.url &&
    (action.kind === "merge-pr" ||
      (current.branch === target.branch && current.head === target.head));

  return {
    details,
    async execute(this: void, signal: AbortSignal, output: (text: string) => void) {
      signal.throwIfAborted();
      if ((await installedCommand(cwd, "gh")) !== file) throw changed();
      if (!sameTarget(await readTarget(signal))) throw changed();
      const api = apiClient(file, host, signal);
      if (JSON.stringify(await readCurrent(api)) !== JSON.stringify(approved)) throw changed();
      if (!sameTarget(await readTarget(signal))) throw changed();
      signal.throwIfAborted();
      let message: string;
      if (action.kind === "create-pr") {
        const created = await api("POST", `${endpoint}/pulls`, {
          base: approved.base.ref,
          head: approved.head.ref,
          title: action.title,
          body: action.body,
          draft: action.draft,
        });
        if (!positiveId(created.number)) throw new Error("GitHub 未返回 PR 编号，请核对 PR 列表。");
        message = `已创建 PR：https://${host}/${slug}/pull/${created.number}`;
        // Creation accepts branch names. Compare the returned tips to catch movement after rechecking.
        try {
          const base = pullRequestTip(created.base);
          const head = pullRequestTip(created.head);
          if (
            !("repo" in approved) ||
            base.repo.id !== approved.repo.id ||
            head.repo.id !== approved.repo.id ||
            base.ref !== approved.base.ref ||
            head.ref !== approved.head.ref ||
            base.sha !== approved.base.sha ||
            head.sha !== approved.head.sha ||
            created.draft !== action.draft
          )
            throw changed();
        } catch {
          throw new Error(`${message}\n返回的分支提交或草稿状态与审批记录不一致，请打开 PR 核对。`);
        }
      } else {
        const merged = await api("PUT", `${endpoint}/pulls/${action.number}/merge`, {
          sha: approved.head.sha,
          merge_method: action.strategy,
        });
        if (merged.merged !== true) throw new Error("GitHub 未确认合并，请核对 PR 状态。");
        message = `已合并 PR #${action.number}（${action.strategy}）。`;
      }
      output(message);
      return { exitCode: 0, output: message, truncated: false };
    },
  };
}
