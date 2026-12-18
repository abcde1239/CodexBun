import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";

const { discover } = vi.hoisted(() => ({ discover: vi.fn() }));
vi.mock("@host/codex/threads/projectThreads/discovery.ts", () => ({
  fetchIndexedThreads: discover,
}));
vi.mock("@host/codex/threads/projectThreads.ts", () => ({ fetchProjectThreads: discover }));

test("only the selected project can edit verified rows, and discovery cannot resurrect an archive", async () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-thread-actions-"));
  const project = join(root, "project");
  const other = join(root, "other");
  mkdirSync(project);
  mkdirSync(other);
  const store = createThreadStore(join(root, "catalog"));
  const otherPath = store.select(other);
  const workspacePath = store.select(project);
  const request = { workspacePath };
  const window = createWindowWorkspace(async () => [], { onEvent() {} }, undefined, store);
  const threadId = "from-codex";
  const discovered = { id: threadId, title: "引擎标题" };
  discover.mockReset();
  discover.mockResolvedValue([discovered]);
  try {
    expect(() =>
      window.editWorkspaceThread({ ...request, threadId, action: { kind: "archive" } }),
    ).toThrow();
    await window.listWorkspaceThreads(request);
    expect(() =>
      window.editWorkspaceThread({
        workspacePath: otherPath,
        threadId,
        action: { kind: "archive" },
      }),
    ).toThrow();
    const loading = window.getConversationHistory(request);
    expect(() =>
      window.editWorkspaceThread({ ...request, threadId, action: { kind: "archive" } }),
    ).toThrow(/忙碌/u);
    await loading;

    expect(
      window.editWorkspaceThread({
        ...request,
        threadId,
        action: { kind: "rename", title: "本地标题" },
      }),
    ).toEqual({
      activeThreadId: null,
      threads: [{ id: threadId, title: "本地标题" }],
    });
    expect(await window.getProjectThreads(request)).toEqual({
      activeThreadId: null,
      threads: [{ id: threadId, title: "本地标题" }],
    });
    window.editWorkspaceThread({ ...request, threadId, action: { kind: "archive" } });
    const archived = {
      activeThreadId: null,
      threads: [],
      archivedThreads: [{ id: threadId, title: "本地标题" }],
    };
    expect(await window.listWorkspaceThreads(request)).toEqual(archived);
    expect(discover).toHaveBeenCalledWith(
      realpathSync.native(project),
      undefined,
      expect.any(AbortSignal),
      undefined,
    );
    discover.mockClear();
    await expect(window.openSavedProject({ ...request, threadId })).rejects.toThrow(/已归档/u);
    await expect(window.activateWorkspaceThread({ ...request, threadId })).rejects.toThrow(
      /已归档/u,
    );
    expect(discover).not.toHaveBeenCalled();

    discover.mockRejectedValue(new Error("engine offline"));
    expect(await window.getProjectThreads(request)).toEqual(archived);
    expect(
      window.editWorkspaceThread({ ...request, threadId, action: { kind: "restore" } }),
    ).toEqual({
      activeThreadId: null,
      threads: [],
    });
    discover.mockResolvedValue([discovered]);
    expect(await window.listWorkspaceThreads(request)).toEqual({
      activeThreadId: null,
      threads: [{ id: threadId, title: "本地标题" }],
    });
  } finally {
    await window.close();
    rmSync(root, { recursive: true, force: true });
  }
});
