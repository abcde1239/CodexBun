import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { readAutoReviewPrerequisites } from "@host/codex/turns/autoReviewPrerequisites.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";

// The adapter tests cover reason classification, not what crosses the engine wire or who
// owns the process. This peer records every packet and can stall or request approval.
const fixture = vi.hoisted(() => ({ version: vi.fn(), resolveCommand: vi.fn(), spawn: vi.fn() }));

vi.mock("node:child_process", async (load) => {
  const actual = await load<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return {
    ...actual,
    execFile: Object.assign(() => {}, { [promisify.custom]: fixture.version }),
    spawn: fixture.spawn,
  };
});
vi.mock("@host/codex/runtime/launchCommand.ts", () => ({
  resolveCodexCommand: fixture.resolveCommand,
}));
vi.mock("@host/codex/turns/autoReviewPrerequisites.ts", async (load) => {
  const actual = await load<typeof import("@host/codex/turns/autoReviewPrerequisites.ts")>();
  return {
    ...actual,
    readAutoReviewPrerequisites: (
      workspace: string,
      owner: AbortSignal,
      binary?: string,
      platform: NodeJS.Platform = "win32",
    ) => actual.readAutoReviewPrerequisites(workspace, owner, binary, platform),
  };
});

const cwd = resolve("diagnostic-project");
const other = resolve("other-project");
const privateValue = "PRIVATE_FIXTURE_VALUE";

beforeEach(() => {
  fixture.version.mockReset().mockResolvedValue({ stdout: "codex-cli 0.172.0\n" });
  fixture.resolveCommand.mockReset().mockReturnValue({ file: "fixture-codex", prefix: [] });
  fixture.spawn.mockReset();
});
afterEach(() => vi.useRealTimers());

function enginePeer(behavior: "ready" | "stall" | "approval" | "config-error" = "ready") {
  type Message = { id?: number | string; method?: string; params?: object };
  const calls: Message[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
    unref: vi.fn(),
  });
  let onReadiness!: () => void;
  const reachedReadiness = new Promise<void>((done) => {
    onReadiness = done;
  });
  const closed = vi.fn();
  function finish() {
    if (closed.mock.calls.length) return;
    closed();
    child.stdout.end();
    child.emit("close");
  }
  child.stdin.once("end", finish);
  child.kill.mockImplementation(() => {
    finish();
    return true;
  });
  const reply = (packet: object) => child.stdout.write(`${JSON.stringify(packet)}\n`);
  child.stdin.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n").filter(Boolean)) {
      const call = JSON.parse(line) as Message;
      calls.push(call);
      const { id, method } = call;
      if (method === "initialize") reply({ id, result: {} });
      if (method === "config/read") {
        if (behavior === "config-error") reply({ id, error: { message: privateValue } });
        else reply({ id, result: { config: { windows: { sandbox: "elevated" }, privateValue } } });
      }
      if (method === "windowsSandbox/readiness") {
        onReadiness();
        if (behavior === "ready") reply({ id, result: { status: "ready", privateValue } });
        if (behavior === "approval")
          reply({
            id: "unexpected",
            method: "item/fileChange/requestApproval",
            params: { privateValue },
          });
      }
    }
  });
  fixture.spawn.mockReturnValue(child);
  return { calls, child, closed, reachedReadiness };
}

test("the explicit diagnostic version-checks the selected engine and readiness leaves the supported mode list unchanged", async () => {
  const peer = enginePeer();
  const workspace = createWindowWorkspace(async () => [cwd], {
    binary: "conversation-only-override",
    onEvent: vi.fn(),
  });
  try {
    await workspace.selectWorkspace();
    expect(workspace.getMainChatPermissionModes({ workspacePath: cwd })).toEqual([
      "read-only",
      "request-approval",
      "auto-review",
      "full-access",
    ]);
    await expect(
      workspace.diagnoseAutoReviewPrerequisites({ workspacePath: other }),
    ).rejects.toThrow("无法检查当前项目的自动审核前提。");
    expect(fixture.resolveCommand).not.toHaveBeenCalled();

    await expect(
      workspace.diagnoseAutoReviewPrerequisites({ workspacePath: cwd }),
    ).resolves.toEqual({
      available: false,
      reason: "execution-boundary-unverified",
    });
    expect(fixture.resolveCommand.mock.calls).toEqual([["conversation-only-override"]]);
    expect(fixture.version).toHaveBeenCalledWith(
      "fixture-codex",
      ["--version"],
      expect.objectContaining({ cwd }),
    );
    expect(fixture.spawn).toHaveBeenCalledExactlyOnceWith(
      "fixture-codex",
      ["app-server"],
      expect.objectContaining({ cwd, stdio: ["pipe", "pipe", "ignore"] }),
    );
    expect(peer.calls.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "config/read",
      "windowsSandbox/readiness",
    ]);
    expect(peer.calls.slice(2).map(({ params }) => params)).toEqual([
      { cwd, includeLayers: false },
      {},
    ]);
    expect(peer.closed).toHaveBeenCalledTimes(1);
    expect(workspace.getMainChatPermissionModes({ workspacePath: cwd })).toEqual([
      "read-only",
      "request-approval",
      "auto-review",
      "full-access",
    ]);
  } finally {
    await workspace.close();
  }
});

test("unsupported platform and mismatched version never spawn the app server", async () => {
  const owner = new AbortController();
  await expect(readAutoReviewPrerequisites(cwd, owner.signal, undefined, "linux")).resolves.toEqual(
    {
      available: false,
      reason: "unsupported-platform",
    },
  );
  expect(fixture.version).not.toHaveBeenCalled();
  fixture.version.mockResolvedValue({ stdout: `codex-cli 0.172.0-preview\n${privateValue}` });
  await expect(readAutoReviewPrerequisites(cwd, owner.signal)).resolves.toEqual({
    available: false,
    reason: "unsupported-engine-version",
  });
  expect(fixture.spawn).not.toHaveBeenCalled();
});

test.each(["config-error", "approval"] as const)(
  "a %s packet does not leak data, retry, or produce an approval reply",
  async (behavior) => {
    const peer = enginePeer(behavior);
    await expect(readAutoReviewPrerequisites(cwd, new AbortController().signal)).resolves.toEqual({
      available: false,
      reason: "unknown",
    });
    const methods = ["initialize", "initialized", "config/read"];
    if (behavior === "approval") methods.push("windowsSandbox/readiness");
    expect(peer.calls.map(({ method }) => method)).toEqual(methods);
    expect(peer.closed).toHaveBeenCalledTimes(1);
  },
);

test("a stalled readiness request is aborted and drained by the diagnostic deadline", async () => {
  vi.useFakeTimers();
  const peer = enginePeer("stall");
  const done = readAutoReviewPrerequisites(cwd, new AbortController().signal);
  await peer.reachedReadiness;
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(done).resolves.toEqual({ available: false, reason: "timed-out" });
  expect(peer.child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(peer.closed).toHaveBeenCalledTimes(1);
});

test.each(["project navigation", "window close"])(
  "%s aborts the peer and rejects the old result",
  async (action) => {
    const peer = enginePeer("stall");
    let path = cwd;
    const workspace = createWindowWorkspace(async () => [path]);
    try {
      await workspace.selectWorkspace();
      const rejected = expect(
        workspace.diagnoseAutoReviewPrerequisites({ workspacePath: cwd }),
      ).rejects.toThrow("无法检查当前项目的自动审核前提。");
      await peer.reachedReadiness;
      if (action === "project navigation") {
        path = other;
        await expect(workspace.selectWorkspace()).resolves.toMatchObject({ path: other });
      } else {
        await workspace.close();
      }
      await rejected;
      expect(peer.child.kill).toHaveBeenCalledWith("SIGKILL");
      expect(peer.closed).toHaveBeenCalledTimes(1);
    } finally {
      await workspace.close();
    }
  },
);
