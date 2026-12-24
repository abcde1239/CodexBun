// @vitest-environment jsdom
import { invalidateWorktree } from "@renderer/services/projectTools/worktreeChanges";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { GitWorktreeDiff, GitWorktreeStatus } from "@shared/git/gitWorktree";
import type { Operation } from "@shared/settings/programming";
import { useGitDiffPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import { GitWorktreePanel } from "@renderer/features/git/components/GitWorktreePanel";
import {
  runBoundedGitMutation,
  getGitWorktreeDiff,
  getGitWorktreeStatus,
} from "@renderer/services/projectTools/gitWorktree";

vi.mock("@renderer/services/projectTools/gitWorktree", () => ({
  runBoundedGitMutation: vi.fn(),
  getGitWorktreeDiff: vi.fn(),
  getGitWorktreeStatus: vi.fn(),
}));
const repoRpc = vi.hoisted(() => ({
  getProjectEnvironment: vi.fn(),
  getRepositoryState: vi.fn(),
  startRepositoryAction: vi.fn(),
  getProjectOperation: vi.fn(),
  cancelProjectOperation: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request: repoRpc }),
}));
const status = vi.mocked(getGitWorktreeStatus);
const diff = vi.mocked(getGitWorktreeDiff);
const sample: GitWorktreeStatus = {
  isRepository: true,
  branch: "topic/fixtures",
  truncated: false,
  entries: [
    { path: "sample.ts", group: "staged", status: "R", originalPath: "before.ts" },
    { path: "sample.ts", group: "unstaged", status: "M" },
    { path: "new.txt", group: "untracked", status: "?" },
  ],
};
const onClose = vi.fn();
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let unmounted: boolean;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  window.localStorage.clear();
  status.mockResolvedValue(sample);
  unmounted = false;
  element = document.body.appendChild(document.createElement("div"));
  root = createRoot(element);
});
afterEach(async () => {
  if (!unmounted) await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});
function PreferenceToggle() {
  const { enabled, choose } = useGitDiffPreference();
  return (
    <button type="button" onClick={() => choose(!enabled)}>
      切换忽略空白
    </button>
  );
}
function render(path = "fixture-a", visible = true) {
  return act(async () =>
    root.render(
      <>
        <PreferenceToggle />
        <GitWorktreePanel visible={visible} workspacePath={path} onClose={onClose} />
      </>,
    ),
  );
}
function button(label: string) {
  const found = [...element.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent.trim()) === label,
  );
  if (!found) throw new Error(`No button: ${label}`);
  return found;
}
function select(group: string) {
  const entry = element.querySelector<HTMLButtonElement>(
    `section[aria-label="${group}"] button.git-worktree-row`,
  );
  if (!entry) throw new Error(`No selectable entry: ${group}`);
  return act(async () => entry.click());
}
function click(label: string) {
  return act(async () => button(label).click());
}

test("a pending push survives folding More, including its stop action and final result", async () => {
  vi.useFakeTimers();
  try {
    const receipt = Promise.withResolvers<Operation>();
    const running: Operation = {
      id: "push-1",
      status: "running",
      exitCode: null,
      output: "",
      truncated: false,
    };
    const scope = { workspacePath: "fixture-a", id: running.id };
    repoRpc.getRepositoryState.mockResolvedValue({
      branch: "main",
      branches: ["main"],
      remotes: [{ name: "origin", url: "https://example.invalid/repo" }],
    });
    repoRpc.startRepositoryAction.mockReturnValue(receipt.promise);
    repoRpc.getProjectOperation.mockResolvedValue({
      ...running,
      status: "cancelled",
      output: "final output",
    });
    await render();
    expect(repoRpc.getRepositoryState).not.toHaveBeenCalled();
    const toggle = "更多 Git 操作";
    await click(toggle);
    await click("推送");
    await click(toggle);
    await act(async () => receipt.resolve(running));
    await click(toggle);
    expect(button("推送").disabled).toBe(true);
    await click("停止操作");
    expect(repoRpc.cancelProjectOperation).toHaveBeenCalledWith(scope);
    await click(toggle);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(550);
    });
    await click(toggle);
    expect(repoRpc.getProjectOperation).toHaveBeenCalledWith(scope);
    expect(element.querySelector('[aria-label="操作结果"]')?.textContent).toContain("final output");
    expect(button("推送").disabled).toBe(false);
    expect(repoRpc.startRepositoryAction).toHaveBeenCalledTimes(1);
    await render("fixture-b");
    await click(toggle);
    expect(element.querySelector('[aria-label="操作结果"]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("open reads the branch, groups, rename and raw status once; untracked content is never requested", async () => {
  await render();
  await render();
  expect(status.mock.calls).toEqual([["fixture-a"]]);
  expect(diff).not.toHaveBeenCalled();
  expect(element.querySelector('aside[aria-label="Git 工作树"]')).not.toBeNull();
  expect(element.textContent).toContain("topic/fixtures");
  expect(element.querySelector('[aria-label="已暂存"]')?.textContent).toContain(
    "R before.ts → sample.ts",
  );
  expect(element.querySelector('[aria-label="未跟踪"] button')).toBeNull();
  expect(element.textContent).toContain("new.txt");
  expect(document.activeElement).toBe(button("关闭 Git 工作树"));
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(onClose).toHaveBeenCalledTimes(1);
  await click("关闭 Git 工作树");
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("same path in two groups has independent selection; late staged failure cannot replace unstaged text", async () => {
  const staged = Promise.withResolvers<GitWorktreeDiff>();
  diff
    .mockReturnValueOnce(staged.promise)
    .mockResolvedValueOnce({ text: "<p>fixture</p>\r\n", truncated: true });
  await render();
  await select("已暂存");
  await select("未暂存");
  expect(diff.mock.calls).toEqual([
    ["fixture-a", { group: "staged", path: "sample.ts" }, false],
    ["fixture-a", { group: "unstaged", path: "sample.ts" }, false],
  ]);
  await act(async () => staged.reject(new Error("obsolete")));
  expect(element.querySelector("pre")?.textContent).toBe("<p>fixture</p>\r\n");
  expect(element.textContent).toContain("差异已截断");
  expect(element.querySelector('[role="alert"]')).toBeNull();
  await select("未暂存");
  expect(element.querySelector("pre")).toBeNull();
  expect(diff).toHaveBeenCalledTimes(2);
});

test("refresh invalidates pending diffs and collapses removed files without reading other patches", async () => {
  const oldDiff = Promise.withResolvers<GitWorktreeDiff>();
  const oldStatus = Promise.withResolvers<GitWorktreeStatus>();
  diff.mockReturnValueOnce(oldDiff.promise);
  status.mockResolvedValueOnce(sample).mockReturnValueOnce(oldStatus.promise);
  await render();
  await select("已暂存");
  await click("刷新 Git 状态");
  await click("刷新 Git 状态");
  await act(async () => {
    oldStatus.resolve({ ...sample, branch: null, entries: [] });
    oldDiff.resolve({ text: "obsolete patch", truncated: false });
  });
  expect(element.textContent).toContain("尚无文件更改");
  expect(element.textContent).toContain("无分支名称");
  expect(element.textContent).not.toContain("sample.ts");
  expect(element.querySelector("pre")).toBeNull();
  expect(diff).toHaveBeenCalledTimes(1);
});

test("workspace change and unmount ignore outstanding reads from an earlier visit to the same path", async () => {
  const old = Promise.withResolvers<GitWorktreeDiff>();
  const pending = Promise.withResolvers<GitWorktreeStatus>();
  const abandoned = Promise.withResolvers<GitWorktreeStatus>();
  diff.mockReturnValueOnce(old.promise);
  status
    .mockResolvedValueOnce(sample)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ...sample, branch: "returned" })
    .mockReturnValueOnce(abandoned.promise);
  await render();
  await select("已暂存");
  await render("fixture-b");
  expect(element.textContent).not.toContain("sample.ts");
  await render();
  await act(async () => {
    pending.reject(new Error("old scope"));
    old.resolve({ text: "obsolete patch", truncated: false });
  });
  expect(element.textContent).toContain("returned");
  expect(element.querySelector('[role="alert"], pre')).toBeNull();
  await click("刷新 Git 状态");
  await act(async () => root.unmount());
  unmounted = true;
  await act(async () => abandoned.resolve(sample));
  expect(element.childElementCount).toBe(0);
  expect(status.mock.calls).toEqual([["fixture-a"], ["fixture-b"], ["fixture-a"], ["fixture-a"]]);
});

test("missing Git, failed reads, a non-repository and a truncated list are not a clean working tree", async () => {
  status
    .mockRejectedValueOnce(new Error("Git was not found on the trusted executable path."))
    .mockRejectedValueOnce(new Error("permission denied"))
    .mockResolvedValueOnce({ ...sample, isRepository: false, entries: [] })
    .mockResolvedValueOnce({ ...sample, truncated: true, entries: [] });
  await render();
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "未在受信任的路径中找到 Git",
  );
  await click("重试读取 Git 状态");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "permission denied",
  );
  await click("重试读取 Git 状态");
  expect(element.querySelector('[role="status"]')?.textContent).toBe(
    "当前项目不是 Git 仓库根目录。选择项目时，请选择包含 .git 的仓库根目录，而不是它的子目录。",
  );
  await click("刷新 Git 状态");
  expect(element.textContent).toContain("文件列表已截断");
  expect(element.textContent).not.toContain("尚无文件更改");
  expect(diff).not.toHaveBeenCalled();
});

test("diff failure keeps the file list and permits retry without rereading status", async () => {
  diff
    .mockRejectedValueOnce(new Error("file changed"))
    .mockResolvedValueOnce({ text: "", truncated: false });
  await render();
  await select("未暂存");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "file changed",
  );
  expect(element.textContent).toContain("new.txt");
  await click("重试读取差异");
  expect(element.textContent).toContain("没有可显示的差异内容");
  expect(status).toHaveBeenCalledTimes(1);
  expect(diff.mock.calls[1]).toEqual(diff.mock.calls[0]);
});

test("an expanded diff reloads with the new preference and rejects responses for the obsolete display mode", async () => {
  const pendingOff = Promise.withResolvers<GitWorktreeDiff>();
  const pendingOn = Promise.withResolvers<GitWorktreeDiff>();
  const pendingOffAgain = Promise.withResolvers<GitWorktreeDiff>();
  diff
    .mockReturnValueOnce(pendingOff.promise)
    .mockReturnValueOnce(pendingOn.promise)
    .mockReturnValueOnce(pendingOffAgain.promise);
  await render();
  await select("未暂存");
  await click("切换忽略空白");
  const selection = { group: "unstaged", path: "sample.ts" };
  expect(diff.mock.calls.slice(0, 2)).toEqual([
    ["fixture-a", selection, false],
    ["fixture-a", selection, true],
  ]);
  expect(window.localStorage.getItem("codexBun.git.diffIgnoreWhitespaceChanges")).toBe("on");
  await act(async () => pendingOff.resolve({ text: "obsolete patch", truncated: false }));
  expect(element.querySelector("pre")).toBeNull();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(element.querySelector('[role="status"]')?.textContent).toContain("正在读取文件差异");
  });
  await act(async () => pendingOn.resolve({ text: "", truncated: false, whitespaceOnly: true }));
  expect(element.querySelector('[role="status"]')?.textContent).toContain("仅有空白变化");
  await click("切换忽略空白");
  expect(diff.mock.calls[2]).toEqual(["fixture-a", selection, false]);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(element.querySelector('[role="status"]')?.textContent).toContain("正在读取文件差异");
  });
  await act(async () => pendingOffAgain.resolve({ text: "raw patch", truncated: false }));
  expect(element.querySelector("pre")?.textContent).toBe("raw patch");
  expect(element.querySelector("[aria-expanded=true]")?.textContent).toContain("sample.ts");
  expect(status.mock.calls).toEqual([["fixture-a"]]);
});

test("the Git worktree form forwards the selected creation steps and shows a partial setup result", async () => {
  status.mockResolvedValue({ ...sample, boundedWrites: true });
  repoRpc.getRepositoryState.mockResolvedValue({
    branch: sample.branch,
    branches: [],
    remotes: [{ name: "upstream", url: "https://example.invalid/repo" }],
  });
  repoRpc.getProjectEnvironment.mockResolvedValue({
    revision: "r1",
    actions: [{ id: "env", name: "Prepare" }],
  });
  vi.mocked(runBoundedGitMutation).mockResolvedValue({
    outcome: "worktree-created",
    path: "fixture-target",
    initialization: "已跳过环境初始化。",
  });
  await render();
  await click("更多 Git 操作");
  const details = [...element.querySelectorAll("details")].find(
    (row) => row.querySelector("summary")?.textContent === "创建工作树",
  )!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  const name = details.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "topic");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const fields = details.querySelectorAll("select");
  for (const [i, value] of [
    [0, "upstream"],
    [1, "env"],
  ] as const) {
    await act(async () => {
      fields[i]!.value = value;
      fields[i]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  await click("确认创建…");
  expect(runBoundedGitMutation).toHaveBeenCalledWith("fixture-a", {
    kind: "worktree",
    branch: sample.branch,
    name: "topic",
    steps: { fetchRemote: "upstream", environmentAction: { id: "env", revision: "r1" } },
  });
  expect(document.querySelector('.app-notification [role="status"]')?.textContent).toContain(
    "fixture-target。可通过项目选择器打开。已跳过环境初始化。",
  );
});

test("a burst of refreshes shares one status read and preserves the expanded patch node", async () => {
  const pending = Promise.withResolvers<GitWorktreeStatus>();
  diff
    .mockResolvedValueOnce({ text: "before", truncated: false })
    .mockResolvedValue({ text: "after", truncated: false });
  await render();
  await select("未暂存");
  const preview = element.querySelector("pre");
  expect(preview?.textContent).toBe("before");
  status.mockReturnValue(pending.promise);
  status.mockClear();
  for (let i = 0; i < 10; i++) await click("刷新 Git 状态");
  const calls = status.mock.calls.length;
  const kept = element.querySelector("pre") === preview;
  await act(async () => pending.resolve(sample));
  expect({ calls, kept, patch: element.querySelector("pre")?.textContent }).toEqual({
    calls: 1,
    kept: true,
    patch: "after",
  });
  expect(element.querySelector("pre")).toBe(preview);
  expect(diff).toHaveBeenCalledTimes(2);
});

test("a failed refresh leaves the last patch readable without enabling stale writes", async () => {
  status.mockResolvedValue({ ...sample, boundedWrites: true });
  diff.mockResolvedValue({ text: "@@ -1 +1 @@\n-old\n+new", truncated: false });
  await render();
  await select("未暂存");
  expect(element.querySelector(".git-worktree-detail .git-worktree-mutation")).not.toBeNull();
  status.mockRejectedValueOnce(new Error("offline"));
  await click("刷新 Git 状态");
  expect(element.querySelector(".git-worktree-detail")?.textContent).toContain("new");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "offline",
  );
  expect(element.querySelector(".git-worktree-detail .git-worktree-mutation")).toBeNull();
  await click("刷新 Git 状态");
  expect(element.querySelector(".git-worktree-detail .git-worktree-mutation")).not.toBeNull();
});

test("hidden worktrees coalesce matching changes and retain a trailing invalidation during a read", async () => {
  vi.useFakeTimers();
  try {
    await render();
    await render("fixture-a", false);
    await act(async () => {
      for (let i = 0; i < 20; i++) invalidateWorktree("fixture-a");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(status).toHaveBeenCalledTimes(1);
    const pending = Promise.withResolvers<GitWorktreeStatus>();
    status.mockReturnValueOnce(pending.promise);
    await render();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(status).toHaveBeenCalledTimes(2);
    await act(async () => {
      invalidateWorktree("fixture-a");
      pending.resolve(sample);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(status).toHaveBeenCalledTimes(3);
    await act(async () => {
      invalidateWorktree("fixture-b");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(status).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

test("an immediately completed branch operation reconciles the branch and files", async () => {
  vi.useFakeTimers();
  try {
    repoRpc.getRepositoryState.mockResolvedValue({
      branch: "main",
      branches: ["main"],
      remotes: [],
    });
    repoRpc.startRepositoryAction.mockResolvedValue({
      id: "checkout",
      status: "completed",
      exitCode: 0,
      output: "",
      truncated: false,
    });
    await render();
    await click("更多 Git 操作");
    status.mockResolvedValueOnce({ ...sample, branch: "main", entries: [] });
    await click("切换分支");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(status).toHaveBeenCalledTimes(2);
    expect(element.querySelector(".git-worktree-branch")?.textContent).toBe("main");
    expect(element.textContent).toContain("尚无文件更改");
  } finally {
    vi.useRealTimers();
  }
});
