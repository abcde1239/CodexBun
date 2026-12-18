import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { runCommand } from "@host/platform/process/commandProcess.ts";
import type { ConfirmBoundedGitMutation } from "@host/workspace/projects/projectTools.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
let fixtureHome: string;
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => fixtureHome,
}));
vi.mock("@host/platform/process/commandProcess.ts", async (original) => ({
  ...(await original<typeof import("@host/platform/process/commandProcess.ts")>()),
  runCommand: vi.fn(),
}));
const parent = realpathSync.native(tmpdir());
const threadId = "01988d12-eeaa-712e-84d3-9b5a591ffc01";
const roots: string[] = [];
const hosts: ReturnType<typeof createConcurrentWindowWorkspace>[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()));
  for (const root of roots.splice(0)) {
    const resolved = realpathSync.native(root);
    if (dirname(resolved) !== parent || !basename(resolved).startsWith("local-chat-worktree-"))
      throw new Error("Refusing to clean an unexpected test directory");
    rmSync(resolved, { recursive: true, force: true });
  }
  vi.resetAllMocks();
});

function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", args, {
    cwd,
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  }).trim();
}
const seed = repositorySeed((project) => {
  git(project, "init", "--template=", "-q", "-b", "main");
  git(project, "config", "user.name", "Fixture");
  git(project, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(project, "note.txt"), "main");
  git(project, "add", "--", "note.txt");
  git(project, "commit", "-qm", "main");
  git(project, "switch", "-qc", "topic/spec");
  writeFileSync(join(project, "note.txt"), "topic snapshot");
  // Presence of a setup script never requests execution or copies untracked contents.
  writeFileSync(join(project, "setup.cmd"), "@echo SHOULD NOT RUN > ran-setup\r\n");
  git(project, "add", "--", "note.txt", "setup.cmd");
  git(project, "commit", "-qm", "topic");
  const ref = "refs/heads/topic/spec";
  const oid = git(project, "rev-parse", ref);
  git(project, "switch", "-q", "main");
  writeFileSync(join(project, "note.txt"), "dirty main");
  // Neither a tag nor a remote-tracking branch is an eligible local base.
  git(project, "tag", "topic-tag", oid);
  git(project, "update-ref", "refs/remotes/origin/topic", oid);
  return { ref, oid };
});

function fixture(confirm?: ConfirmBoundedGitMutation) {
  const root = realpathSync.native(mkdtempSync(join(parent, "local-chat-worktree-")));
  roots.push(root);
  fixtureHome = root;
  const project = join(root, "project");
  const { ref, oid } = seed(project);
  const store = createThreadStore(join(root, "store"));
  store.select(project);
  const host = createConcurrentWindowWorkspace(
    async () => [],
    { onEvent() {} },
    undefined,
    store,
    undefined,
    undefined,
    undefined,
    confirm,
  );
  hosts.push(host);
  return { host, store, project, root, request: { workspacePath: project, base: { ref, oid } } };
}

test.skipIf(process.platform !== "win32")(
  "binds an explicitly selected local branch worktree before thread/start and first turn",
  async () => {
    const confirm = vi.fn(async () => true);
    const { host, store, project, request } = fixture(confirm);
    const options = await host.getLocalChatWorktreeOptions({ workspacePath: project });
    expect(options.branches.map(({ ref }) => ref)).toEqual(["refs/heads/main", request.base.ref]);
    const setupPath = ".codex/environments/environment.toml";
    const text = '[setup]\nscript = "Set-Content ran-setup NEVER"\n';
    mkdirSync(join(project, ".codex", "environments"), { recursive: true });
    expect(await host.previewEnvironmentFile({ workspacePath: project })).toEqual({
      status: "missing",
    });
    await expect(
      host.previewEnvironmentFile({ workspacePath: dirname(project) }),
    ).rejects.toThrow();
    writeFileSync(join(project, setupPath), text);
    const team = ".codex/environments/team.toml";
    writeFileSync(join(project, team), "label = 'Team'");
    expect(await host.listProjectEnvironmentFiles({ workspacePath: project })).toEqual({
      names: ["environment.toml", "team.toml"],
      truncated: false,
    });
    expect(
      await host.previewEnvironmentFile({ workspacePath: project, name: "team.toml" }),
    ).toMatchObject({ relativePath: team, text: "label = 'Team'" });
    expect(
      await host.previewEnvironmentFile({ workspacePath: project, name: "../team.toml" }),
    ).toEqual({ status: "unavailable" });
    expect(await host.previewEnvironmentFile({ workspacePath: project })).toEqual({
      status: "review",
      relativePath: setupPath,
      text,
    });
    const { workspace: target, preparation } = (await host.createLocalChatWorktree(request))!;
    expect(preparation).toEqual({ status: "review", relativePath: setupPath, text });
    expect(existsSync(join(target.path, setupPath))).toBe(false);
    expect(confirm).toHaveBeenCalledWith(
      project,
      expect.stringContaining("新聊天"),
      expect.stringContaining(request.base.oid),
      expect.any(AbortSignal),
    );
    expect(host.getWorkspace()).toEqual(target);
    expect(store.lastWorkspace()).toBe(target.path);
    expect(store.projectThreads(target.path)).toMatchObject({ activeThreadId: null, threads: [] });
    expect(openAppServer).not.toHaveBeenCalled();
    expect(git(target.path, "rev-parse", "HEAD")).toBe(request.base.oid);
    expect(git(target.path, "branch", "--show-current")).toBe("");
    expect(git(project, "branch", "--show-current")).toBe("main");
    expect(readFileSync(join(target.path, "note.txt"), "utf8")).toBe("topic snapshot");
    expect(readFileSync(join(project, "note.txt"), "utf8")).toBe("dirty main");
    expect(existsSync(join(target.path, "ran-setup"))).toBe(false);

    const methods: [string, Record<string, unknown>][] = [];
    vi.mocked(openAppServer).mockImplementation(async (options) => {
      expect(options.workspace).toBe(target.path);
      return {
        async request(method: string, params: Record<string, unknown>) {
          methods.push([method, params]);
          if (method === "thread/start")
            return {
              thread: { id: threadId, cwd: options.workspace, turns: [], archived: false },
              cwd: options.workspace,
              approvalPolicy: "never",
              approvalsReviewer: "user",
              activePermissionProfile: null,
              runtimeWorkspaceRoots: [options.workspace],
              sandbox: { type: "readOnly", networkAccess: false },
            };
          if (method === "turn/start") {
            queueMicrotask(() =>
              options.onNotification({
                method: "turn/completed",
                params: {
                  threadId,
                  turn: { id: "turn-1", status: "completed" },
                },
              }),
            );
            return { turn: { id: "turn-1" } };
          }
          throw new Error(`Unexpected method ${method}`);
        },
        async close() {},
      } as Awaited<ReturnType<typeof openAppServer>>;
    });
    await host.getConversationHistory({ workspacePath: target.path });
    await host.sendMessage("first worktree prompt");
    expect(methods).toEqual([
      ["thread/start", expect.objectContaining({ cwd: target.path })],
      [
        "turn/start",
        {
          threadId,
          input: [{ type: "text", text: "first worktree prompt", text_elements: [] }],
        },
      ],
    ]);
    expect(store.projectThreads(target.path).activeThreadId).toBe(threadId);
    expect(store.projectThreads(project).activeThreadId).toBeNull();
  },
  90_000,
);

test.skipIf(process.platform !== "win32")(
  "rejects an arbitrary source, denial, a moved base, and a nonblank chat without registering a directory",
  async () => {
    const confirm = vi.fn<ConfirmBoundedGitMutation>().mockResolvedValueOnce(false);
    const { host, store, project, root, request } = fixture(confirm);
    await expect(
      host.createLocalChatWorktree({ ...request, workspacePath: root }),
    ).rejects.toThrow();
    await expect(
      host.createLocalChatWorktree({
        ...request,
        base: { ...request.base, ref: "refs/remotes/origin/topic" },
      }),
    ).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
    await expect(host.createLocalChatWorktree(request)).resolves.toBeNull();
    confirm.mockImplementationOnce(async () => {
      git(project, "update-ref", request.base.ref, "HEAD");
      return true;
    });
    await expect(host.createLocalChatWorktree(request)).rejects.toThrow("Git 状态已更改");
    store.bind(project, threadId);
    await expect(host.createLocalChatWorktree(request)).rejects.toThrow("尚未发送");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(readdirSync(root).sort((a, b) => a.localeCompare(b))).toEqual(["project", "store"]);
    expect(store.registeredPaths()).toEqual([project]);
    expect(host.getWorkspace()?.path).toBe(project);
    expect(openAppServer).not.toHaveBeenCalled();
  },
  30_000,
);

test("fails closed when desktop worktree confirmation is unavailable", async () => {
  const { host, store, project, request } = fixture();
  await expect(host.getLocalChatWorktreeOptions({ workspacePath: project })).rejects.toThrow(
    "不支持",
  );
  await expect(host.createLocalChatWorktree(request)).rejects.toThrow("不支持");
  expect(store.registeredPaths()).toEqual([project]);
});

test.skipIf(process.platform !== "win32")(
  "settings creates and registers a worktree while preserving the current chat and dirty source",
  async () => {
    const confirm = vi
      .fn<ConfirmBoundedGitMutation>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { host, store, project, request } = fixture(confirm);
    store.bind(project, threadId);
    await expect(host.createManagedWorktree(request)).resolves.toBeNull();
    expect(store.registeredPaths()).toEqual([project]);
    const target = await host.createManagedWorktree(request);
    expect(target).toBeTruthy();
    expect(confirm).toHaveBeenLastCalledWith(
      project,
      "创建并登记本地工作树",
      expect.stringContaining(request.base.oid),
      expect.any(AbortSignal),
    );
    expect(git(target!.path, "rev-parse", "HEAD")).toBe(request.base.oid);
    expect(await host.getRegisteredGitWorktrees({ workspacePath: project })).toContainEqual(target);
    expect(store.projectThreads(project).activeThreadId).toBe(threadId);
    expect(store.lastWorkspace()).toBe(project);
    expect(host.getWorkspace()?.path).toBe(project);
    expect(readFileSync(join(project, "note.txt"), "utf8")).toBe("dirty main");
    expect(openAppServer).not.toHaveBeenCalled();
  },
  30000,
);

test.skipIf(process.platform !== "win32")(
  "creation waits for approved fetch, then separately approves a saved action in the actual checkout",
  async () => {
    const confirm = vi.fn<ConfirmBoundedGitMutation>().mockResolvedValue(true);
    const { host, project, request, store } = fixture(confirm);
    git(project, "remote", "add", "origin", "https://fixture.invalid/project.git");
    const config = await host.saveProjectEnvironment({
      workspacePath: project,
      config: {
        revision: "empty",
        shell: "cmd",
        editor: "code",
        actions: [
          {
            id: "setup",
            shell: "cmd",
            name: "Fixture setup",
            command: "copy /y note.txt prepared.txt",
          },
        ],
      },
    });
    const steps = {
      fetchRemote: "origin",
      environmentAction: { id: "setup", revision: config.revision },
    };
    confirm.mockResolvedValueOnce(false);
    expect(await host.createLocalChatWorktree({ ...request, steps })).toBeNull();
    expect(runCommand).not.toHaveBeenCalled();
    expect(store.registeredPaths()).toEqual([project]);

    const transport = { exitCode: 1, stdout: "", output: "", truncated: false };
    vi.mocked(runCommand).mockResolvedValueOnce(transport);
    await expect(host.createLocalChatWorktree({ ...request, steps })).rejects.toThrow(
      "获取远端分支失败",
    );
    expect(store.registeredPaths()).toEqual([project]);

    const system = await vi.importActual<typeof import("@host/platform/process/commandProcess.ts")>(
      "@host/platform/process/commandProcess.ts",
    );
    vi.mocked(runCommand)
      .mockResolvedValueOnce({ ...transport, exitCode: 0 })
      .mockImplementationOnce(system.runCommand);
    const result = await host.createLocalChatWorktree({ ...request, steps });
    expect(result?.preparation.initialization).toBe("环境初始化已完成。");
    const target = result!.workspace.path;
    const last = confirm.mock.calls.slice(-3);
    expect(last[0]?.slice(0, 2)).toEqual([project, "创建工作树前获取远端分支"]);
    expect(last[1]?.[2]).toContain(request.base.oid);
    expect(last[2]?.slice(0, 3)).toEqual([
      target,
      "运行环境动作：Fixture setup",
      "Shell：cmd\ncopy /y note.txt prepared.txt",
    ]);
    const [, fetchArgs] = vi.mocked(runCommand).mock.calls[1]!;
    expect(fetchArgs).toContain("refs/heads/topic/spec:refs/remotes/origin/topic/spec");
    expect(readFileSync(join(target, "prepared.txt"), "utf8")).toBe("topic snapshot");
    expect(existsSync(join(project, "prepared.txt"))).toBe(false);
    expect(existsSync(join(target, "ran-setup"))).toBe(false);
  },
  60_000,
);

test.skipIf(process.platform !== "win32")(
  "keeps created trees when setup is declined or the approved configuration or checkout changes",
  async () => {
    const confirm = vi.fn<ConfirmBoundedGitMutation>().mockResolvedValue(true);
    const { host, project, request, store } = fixture(confirm);
    const save = (revision: string, command: string) =>
      host.saveProjectEnvironment({
        workspacePath: project,
        config: {
          revision,
          shell: "cmd",
          editor: "code",
          actions: [{ id: "setup", name: "Setup", shell: "cmd", command }],
        },
      });
    const config = await save("empty", "echo initial");
    const steps = { environmentAction: { id: "setup", revision: config.revision } };
    confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const skipped = await host.createManagedWorktree({ ...request, steps });
    expect(skipped).toMatchObject({ initialization: "已跳过环境初始化。" });
    expect(store.registeredPaths()).toContain(skipped!.path);

    confirm.mockImplementation(async (cwd, title) => {
      if (title.startsWith("运行环境动作")) {
        git(cwd, "update-index", "--skip-worktree", "note.txt");
        writeFileSync(join(cwd, "note.txt"), "unexpected edit");
      }
      return true;
    });
    const dirty = await host.runBoundedGitMutation({
      workspacePath: project,
      action: { kind: "worktree", name: "dirty", branch: "main", steps },
    });
    expect(dirty).toMatchObject({
      outcome: "worktree-created",
      initialization: expect.stringContaining("文件已变化"),
    });
    confirm.mockImplementation(async (_, title) => {
      if (title.startsWith("运行环境动作")) {
        // Another config writer can publish a new revision during approval.
        const { environmentStore } = await import("@host/platform/storage/environmentStore.ts");
        const environments = environmentStore(join(fixtureHome, ".codexbun", "environments"));
        await environments.save(project, {
          ...config,
          actions: [{ ...config.actions[0]!, command: "echo changed" }],
        });
      }
      return true;
    });
    const stale = await host.createManagedWorktree({ ...request, steps });
    expect(stale).toMatchObject({ initialization: expect.stringContaining("环境配置已变化") });
    expect(store.registeredPaths()).toContain(stale!.path);
    expect(runCommand).not.toHaveBeenCalled();
  },
  120_000,
);
