import { afterEach, expect, test, vi } from "vite-plus/test";
import { createProjectTools, projectHasOperation } from "@host/workspace/projects/projectTools.ts";

const execute = vi.hoisted(() => vi.fn());
vi.mock("@host/tools/git/actions.ts", () => ({
  prepareRepositoryAction: vi.fn(async () => ({ details: "fixture", execute })),
  repositoryState: vi.fn(),
  githubEntries: vi.fn(),
  githubDetail: vi.fn(),
}));
vi.mock("@host/tools/terminal/project.ts", () => ({
  createProjectTerminals: () => ({ handlers: {}, close: async () => {}, invalidateTerminal() {} }),
}));
afterEach(() => vi.clearAllMocks());
function fixture(allowed = true, reserve?: () => () => void) {
  const owner = { path: "isolated-operation-project", name: "fixture" };
  const release = vi.fn(),
    confirm = vi.fn(async () => allowed);
  let current = true;
  const tools = createProjectTools({
    selectedProject: () => owner,
    isCurrent: () => current,
    isSelected: () => current,
    writeBlocked: () => false,
    reserveNavigation: reserve ?? (() => release),
    savedStore: () => {
      throw new Error("Unexpected registry access");
    },
    readWorktreeActivity: () => ({ currentWorkspacePaths: [], activeWorkspacePaths: [] }),
    assertProjectRoot() {},
    assertSourceDirectory() {},
    confirmBoundedGitMutation: confirm,
  });
  return {
    ...tools,
    release,
    confirm,
    switchAway: () => {
      current = false;
    },
    start: () =>
      tools.handlers.startRepositoryAction({
        workspacePath: owner.path,
        action: { kind: "fetch", branch: "main", remote: "origin" },
      }),
    owner,
  };
}
test("denied consent starts no child and reserves no project operation", async () => {
  const f = fixture(false);
  try {
    expect(await f.start()).toBeNull();
    expect(execute).not.toHaveBeenCalled();
    expect(projectHasOperation(f.owner.path)).toBe(false);
  } finally {
    await f.close();
  }
});
test("cancellation waits for the child, releases navigation, rejects foreign operation IDs and allows a new run", async () => {
  execute.mockImplementation(
    (signal: AbortSignal) =>
      new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => resolve({ exitCode: null, output: "partial", truncated: false }),
          { once: true },
        ),
      ),
  );
  const f = fixture(),
    peer = fixture();
  try {
    const operation = (await f.start())!;
    expect(projectHasOperation(f.owner.path)).toBe(true);
    await expect(peer.start()).rejects.toThrow("进行中");
    expect(() =>
      f.handlers.getProjectOperation({ workspacePath: "other", id: operation.id }),
    ).toThrow();
    f.handlers.cancelProjectOperation({ workspacePath: f.owner.path, id: operation.id });
    await vi.waitFor(() => expect(f.release).toHaveBeenCalledOnce());
    expect(projectHasOperation(f.owner.path)).toBe(false);
    expect(
      f.handlers.getProjectOperation({ workspacePath: f.owner.path, id: operation.id }).status,
    ).toBe("cancelled");
    execute.mockResolvedValue({ exitCode: 0, output: "done", truncated: false });
    expect(await peer.start()).toMatchObject({ status: "running" });
  } finally {
    await f.close();
    await peer.close();
  }
});
test("window close aborts and drains its child; a changed owner cannot read its result", async () => {
  execute.mockImplementation(
    (signal: AbortSignal) =>
      new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => resolve({ exitCode: null, output: "closed", truncated: false }),
          { once: true },
        ),
      ),
  );
  const f = fixture();
  const operation = (await f.start())!;
  f.switchAway();
  expect(() =>
    f.handlers.cancelProjectOperation({ workspacePath: f.owner.path, id: operation.id }),
  ).toThrow();
  await f.close();
  expect(projectHasOperation(f.owner.path)).toBe(false);
  expect(f.release).toHaveBeenCalledOnce();
});

test("a failed navigation reservation releases the project for another window", async () => {
  const blocked = fixture(true, () => {
    throw new Error("navigation busy");
  });
  const peer = fixture();
  try {
    await expect(blocked.start()).rejects.toThrow("navigation busy");
    expect(execute).not.toHaveBeenCalled();
    expect(projectHasOperation(peer.owner.path)).toBe(false);
    execute.mockResolvedValue({ exitCode: 0, output: "", truncated: false });
    expect(await peer.start()).toMatchObject({ status: "running" });
  } finally {
    await blocked.close();
    await peer.close();
  }
});

test("caps finished output and expires its history without retaining timers after close", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const get = (id: string) => f.handlers.getProjectOperation({ workspacePath: f.owner.path, id });
  try {
    execute.mockResolvedValue({ exitCode: 0, output: "x".repeat(524289), truncated: false });
    const ids: string[] = [];
    for (let i = 0; i < 17; i++) {
      ids.push((await f.start())!.id);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(() => get(ids[0]!)).toThrow();
    expect(get(ids[1]!)).toMatchObject({ status: "completed", truncated: true });
    expect(get(ids[16]!).output).toHaveLength(524288);
    await vi.advanceTimersByTimeAsync(600000);
    expect(() => get(ids[16]!)).toThrow();
    const last = (await f.start())!;
    await vi.advanceTimersByTimeAsync(0);
    await f.close();
    expect(() => get(last.id)).toThrow();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await f.close();
    vi.useRealTimers();
  }
});
