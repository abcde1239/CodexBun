import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  createPullRequestGenerations,
  generateGitHubPullRequest,
} from "@host/workspace/git/generateGitHubPullRequest.ts";

const provider = vi.hoisted(() => ({
  active: vi.fn(),
  launch: vi.fn(),
  check: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@host/codex/providers/providerStore.ts", () => ({ desktopProviderStore: () => provider }));
vi.mock("@host/codex/client/appServer.ts", () => ({ checkProviderSource: provider.check }));
let cwd: string;
let head: string;
const signal = new AbortController().signal;
const runGit = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=PR fixture", "-c", "user.email=fixture@example.invalid", ...args],
    {
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
        GIT_CONFIG_GLOBAL: join(cwd, "absent"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    },
  ).trim();
const generate = (base?: string) =>
  generateGitHubPullRequest(
    cwd,
    {
      workspacePath: cwd,
      head,
      branch: "topic",
      instructions: "Use Chinese",
      base,
    },
    signal,
  );

const git = (...args: string[]) => runGit(cwd, ...args);
const seed = repositorySeed((cwd) => {
  const git = (...args: string[]) => runGit(cwd, ...args);
  git("init", "--template=", "--initial-branch=release");
  git("commit", "--allow-empty", "-m", "Ancestor");
  git("remote", "add", "origin", "https://github.com/example/fixture");
  git("checkout", "-b", "topic");
  writeFileSync(join(cwd, "feature.txt"), "committed feature\n");
  git("add", "feature.txt");
  git("commit", "-m", "Implement feature");
  const head = git("rev-parse", "HEAD");
  git("checkout", "release");
  writeFileSync(join(cwd, "release.txt"), "base-only material\n");
  git("add", "release.txt");
  git("commit", "-m", "Base-only commit");
  git("update-ref", "refs/remotes/origin/release", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release");
  git("checkout", "topic");
  writeFileSync(join(cwd, "feature.txt"), "staged secret\n");
  git("add", "feature.txt");
  writeFileSync(join(cwd, "feature.txt"), "dirty secret\n");
  return head;
});
beforeEach(async () => {
  cwd = await realpath(await mkdtemp(join(tmpdir(), "codexbun-pr-generation-")));
  head = seed(cwd);
  vi.stubGlobal("fetch", provider.fetch);
  vi.stubEnv("CODEXBUN_CODEX_BINARY", "fixture-cli");
  provider.active.mockReturnValue({ id: "fixture" });
  provider.launch.mockResolvedValue({
    model: "model",
    baseUrl: "http://localhost/v1",
    envKey: "fixture",
    env: { fixture: "test-key" },
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  await rm(cwd, { recursive: true, force: true });
});

function message(text: string) {
  return { type: "message", role: "assistant", content: [{ type: "output_text", text }] };
}
const valid = message('{"title":"Draft","body":"Summary"}');
const response = (...output: object[]) => Response.json({ status: "completed", output });

test("sends one tool-free request with the committed three-dot diff and custom instructions", async () => {
  provider.fetch.mockImplementation(async (url: string, init: RequestInit) => {
    expect(url).toBe("http://localhost/v1/responses");
    expect(init.redirect).toBe("error");
    if (typeof init.body !== "string") throw new Error("Expected JSON request body");
    const request = JSON.parse(init.body);
    expect(request).toMatchObject({
      model: "model",
      tools: [],
      tool_choice: "none",
      store: false,
      stream: false,
    });
    expect(request.input).toContain("Use Chinese");
    expect(request.input).toContain("Implement feature");
    expect(request.input).toContain("+committed feature");
    expect(request.input).not.toMatch(
      /base-only material|Base-only commit|staged secret|dirty secret/,
    );
    return response(valid);
  });
  expect(await generate()).toEqual({
    base: "release",
    title: "Draft",
    body: "Summary",
    source: "provider",
  });
  expect(provider.check).toHaveBeenCalledWith(cwd, "fixture-cli", expect.any(AbortSignal));
  expect(provider.fetch).toHaveBeenCalledOnce();
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("status", "--short")).toBe("MM feature.txt");
});

test("uses a local summary without contacting a model for the default account", async () => {
  provider.active.mockReturnValue(null);
  const result = await generate();
  expect(result).toMatchObject({ base: "release", title: "Implement feature", source: "local" });
  expect(result.body).toContain("feature.txt");
  expect(result.body).not.toMatch(/release.txt|secret/);
  expect(provider.fetch).not.toHaveBeenCalled();
  expect(provider.check).not.toHaveBeenCalled();
});

test("rejects unknown bases, stale heads and identical branches before sampling", async () => {
  await expect(generate("unknown")).rejects.toThrow("找不到目标分支");
  await expect(generate("topic")).rejects.toThrow("不同");
  head = "0".repeat(40);
  await expect(generate("release")).rejects.toThrow("刷新");
  expect(provider.fetch).not.toHaveBeenCalled();
});

test("rejects tool calls even alongside valid text, malformed drafts and moved references", async () => {
  provider.fetch.mockResolvedValueOnce(
    response(valid, { type: "function_call", name: "exec_command" }),
  );
  await expect(generate("release")).rejects.toThrow("纯文本");
  expect(provider.fetch).toHaveBeenCalledTimes(1);
  provider.fetch.mockResolvedValueOnce(response(message('{"title":"Draft"}')));
  await expect(generate("release")).rejects.toThrow("无效");
  provider.fetch.mockImplementationOnce(async () => {
    git("update-ref", "refs/remotes/origin/release", head);
    return response(valid);
  });
  await expect(generate("release")).rejects.toThrow("刷新");
}, 30_000);

test("only the owning request can cancel a pending generation", async () => {
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  provider.fetch.mockImplementationOnce(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
        started();
      }),
  );
  const drafts = createPullRequestGenerations(signal);
  const params = {
    workspacePath: cwd,
    head,
    branch: "topic",
    instructions: "",
    requestId: "first",
  };
  const pending = drafts.generate(cwd, params);
  await ready;
  drafts.cancel({ ...params, requestId: "other" });
  await expect(drafts.generate(cwd, { ...params, requestId: "next" })).rejects.toThrow("正在生成");
  drafts.cancel(params);
  await expect(pending).rejects.toThrow();
});
