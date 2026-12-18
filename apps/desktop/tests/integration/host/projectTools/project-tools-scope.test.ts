import { afterEach, expect, test, vi } from "vite-plus/test";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { readProjectDirectory, readProjectFile } from "@host/platform/files/projectFiles.ts";
import type { ProjectPty } from "@host/tools/terminal/project.ts";

const prepare = vi.hoisted(() => vi.fn());
vi.mock("@host/platform/files/projectFiles.ts", () => ({
  readProjectDirectory: vi.fn(),
  readProjectFile: vi.fn(),
}));
vi.mock("@host/tools/terminal/project.ts", async (original) => {
  const terminal = await original<typeof import("@host/tools/terminal/project.ts")>();
  return {
    ...terminal,
    createProjectTerminals: (options: Parameters<typeof terminal.createProjectTerminals>[0]) =>
      terminal.createProjectTerminals({ ...options, prepare }),
  };
});
afterEach(() => vi.resetAllMocks());

function fakePty() {
  return {
    write: vi.fn(),
    resize: vi.fn(),
    stop: vi.fn(async () => {}),
    exited: new Promise<number>(() => {}),
  } satisfies ProjectPty;
}

test("file and terminal tools reject stale selections, including a switch during shell discovery", async () => {
  const dirs = ["A", "B"];
  const api = createWindowWorkspace(async () => [dirs.shift()!]);
  try {
    await expect(api.openProjectTerminal({ workspacePath: "A" })).rejects.toThrow();
    await api.selectWorkspace();
    await expect(
      api.getProjectDirectory({ workspacePath: "B", relativePath: "" }),
    ).rejects.toThrow();
    await expect(
      api.getProjectFile({ workspacePath: "B", relativePath: "notes.md" }),
    ).rejects.toThrow();
    expect(readProjectDirectory).not.toHaveBeenCalled();
    expect(readProjectFile).not.toHaveBeenCalled();
    const gate = Promise.withResolvers<() => ProjectPty>();
    const start = vi.fn(fakePty);
    prepare.mockReturnValueOnce(gate.promise);
    const stale = api.openProjectTerminal({ workspacePath: "A" });
    const rejected = expect(stale).rejects.toThrow();
    await api.selectWorkspace();
    gate.resolve(start);
    await rejected;
    expect(start).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledExactlyOnceWith("A");
  } finally {
    await api.close();
  }
  await expect(api.openProjectTerminal({ workspacePath: "B" })).rejects.toThrow();
});

test("committed project change revokes the old PTY and window close retires the next one", async () => {
  const dirs = ["A", "B"];
  const api = createWindowWorkspace(async () => [dirs.shift()!]);
  const a = fakePty();
  const b = fakePty();
  prepare.mockResolvedValueOnce(() => a).mockResolvedValueOnce(() => b);
  try {
    await api.selectWorkspace();
    const first = await api.openProjectTerminal({ workspacePath: "A" });
    await api.selectWorkspace();
    expect(a.stop).toHaveBeenCalledTimes(1);
    expect(() => api.readProjectTerminal({ ...first, workspacePath: "A", cursor: 0 })).toThrow();
    expect(() =>
      api.writeProjectTerminal({ ...first, workspacePath: "B", data: "forged" }),
    ).toThrow();
    const second = await api.openProjectTerminal({ workspacePath: "B" });
    expect(second.sessionId).not.toBe(first.sessionId);
  } finally {
    await api.close();
  }
  expect(b.stop).toHaveBeenCalledTimes(1);
  expect(a.stop).toHaveBeenCalledTimes(1);
  expect(a.write).not.toHaveBeenCalled();
});
