// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { WorktreeSettings } from "@renderer/features/settings/components/git/WorktreeSettings";
import type { LocalPreparation } from "@shared/git/localChatWorktree";
import { getRegisteredGitWorktrees } from "@renderer/services/projectTools/gitWorktree";
import {
  getLocalChatWorktreeOptions,
  createManagedWorktree,
  archiveManagedWorktree,
} from "@renderer/services/projectTools/localChatWorktree";

vi.mock("@renderer/services/projectTools/gitWorktree", () => ({
  getRegisteredGitWorktrees: vi.fn(),
}));
const { preview } = vi.hoisted(() => ({ preview: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({
    request: {
      previewEnvironmentFile: preview,
      getRepositoryState: async () => ({ remotes: [{ name: "origin" }] }),
      getProjectEnvironment: async () => ({
        revision: "saved",
        actions: [{ id: "setup", name: "准备依赖" }],
      }),
    },
  }),
}));
vi.mock("@renderer/services/projectTools/localChatWorktree", () => ({
  getLocalChatWorktreeOptions: vi.fn(),
  createManagedWorktree: vi.fn(),
  archiveManagedWorktree: vi.fn(),
}));
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
test("only reads branches on demand and refreshes actual registrations after create and archive without switching chats", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const tree = { name: "topic", path: "D:/topic" };
  const base = { ref: "refs/heads/main", oid: "a".repeat(40) };
  const projects = {
    items: [],
    registeredCount: 1,
    loaded: true,
    loadError: "",
    busy: false,
    blockedReason: "",
    refresh: vi.fn(async () => {}),
    choose: vi.fn(),
    openWorktree: vi.fn(),
  };
  vi.mocked(getRegisteredGitWorktrees)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([tree])
    .mockResolvedValueOnce([]);
  vi.mocked(getLocalChatWorktreeOptions).mockResolvedValue({ branches: [base], truncated: false });
  vi.mocked(createManagedWorktree).mockResolvedValue(tree);
  preview.mockResolvedValueOnce({ status: "missing" }).mockResolvedValueOnce({
    status: "review",
    relativePath: ".codex/environments/environment.toml",
    text: "source setup",
  });
  vi.mocked(archiveManagedWorktree).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const button = (name: string) =>
    [...node.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const click = (name: string) => act(async () => button(name).click());
  try {
    await act(async () => root.render(<WorktreeSettings path="D:/main" projects={projects} />));
    expect(getLocalChatWorktreeOptions).not.toHaveBeenCalled();
    await click("新建工作树…");
    expect(button("创建并登记").disabled).toBe(true);
    await act(async () => {
      const select = node.querySelector("select")!;
      select.value = base.ref;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("创建并登记");
    expect(createManagedWorktree).toHaveBeenCalledWith({ workspacePath: "D:/main", base });
    expect(preview.mock.calls.map(([request]) => request.workspacePath)).toEqual([
      tree.path,
      "D:/main",
    ]);
    expect(node.textContent).toContain(tree.path);
    expect(node.textContent).toContain("来自当前项目的环境文件");
    expect(node.querySelector("pre")?.textContent).toBe("source setup");
    await click("移出项目列表…");
    expect(node.textContent).toContain("已取消移出");
    expect(projects.refresh).toHaveBeenCalledTimes(1);
    await click("移出项目列表…");
    expect(archiveManagedWorktree).toHaveBeenCalledWith("D:/main", tree.path);
    expect(node.textContent).not.toContain(tree.path);
    expect(projects.refresh).toHaveBeenCalledTimes(2);
    expect(projects.openWorktree).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

test("validates and remembers successful per-project names and drops a late review after switching trees", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  const source = "D:/main";
  const first = { name: "first", path: "D:/first" };
  const second = { name: "second", path: "D:/second" };
  const base = { ref: "refs/heads/main", oid: "a".repeat(40) };
  const projects = {
    items: [],
    registeredCount: 1,
    loaded: true,
    loadError: "",
    busy: false,
    blockedReason: "",
    refresh: vi.fn(),
    choose: vi.fn(),
  };
  const key = `codexBun.managedWorktreePrefix.v1:${source}`;
  const buttons = (name: string) =>
    [...node.querySelectorAll("button")].filter((item) => item.textContent === name);
  const click = (name: string, index = 0) => act(async () => buttons(name)[index].click());
  const late = Promise.withResolvers<LocalPreparation>();
  vi.mocked(getRegisteredGitWorktrees)
    .mockResolvedValueOnce([second])
    .mockResolvedValue([first, second]);
  vi.mocked(getLocalChatWorktreeOptions).mockResolvedValue({ branches: [base], truncated: false });
  vi.mocked(createManagedWorktree).mockResolvedValueOnce(null).mockResolvedValueOnce(first);
  preview.mockReturnValueOnce(late.promise).mockResolvedValueOnce({
    status: "review",
    relativePath: ".codex/environments/environment.toml",
    text: "second tree setup",
  });
  async function input(text: string) {
    const field = node.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  try {
    await act(async () => root.render(<WorktreeSettings path={source} projects={projects} />));
    await click("新建工作树…");
    await act(async () => {
      const select = node.querySelector("select")!;
      select.value = base.ref;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const selects = node.querySelectorAll("select");
    await act(async () => {
      selects[1]!.value = "origin";
      selects[1]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      selects[2]!.value = "setup";
      selects[2]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await input("../outside");
    expect(buttons("创建并登记")[0].disabled).toBe(true);
    await input("release");
    await click("创建并登记");
    expect(localStorage.getItem(key)).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    await click("创建并登记");
    expect(createManagedWorktree).toHaveBeenLastCalledWith({
      workspacePath: source,
      base,
      directoryPrefix: "release",
      steps: { fetchRemote: "origin", environmentAction: { id: "setup", revision: "saved" } },
    });
    expect(localStorage.getItem(key)).toBe("release");
    await click("准备环境", 1);
    await act(async () => late.resolve({ status: "missing" }));
    expect(preview.mock.calls.map(([request]) => request.workspacePath)).toEqual([
      first.path,
      second.path,
    ]);
    expect(node.querySelector("pre")?.textContent).toBe("second tree setup");
    await click("新建工作树…");
    expect(node.querySelector("input")?.value).toBe("release");
    expect([...node.querySelectorAll("select")].map((field) => field.value)).toEqual(["", "", ""]);
    await act(async () =>
      root.render(<WorktreeSettings key="other" path="D:/other" projects={projects} />),
    );
    await click("新建工作树…");
    expect(node.querySelector("input")?.value).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});
