// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { WorktreeRecoveryState } from "@shared/git/worktreeRecovery";
import { WorktreeRecoverySettings } from "@renderer/features/settings/components/git/WorktreeRecoverySettings";

const request = vi.hoisted(() => ({
  getWorktreeRecovery: vi.fn(),
  setWorktreeRecovery: vi.fn(),
  collectOldWorktrees: vi.fn(),
  restoreWorktreeSnapshot: vi.fn(),
  adoptWorktreeForRecovery: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request }),
}));

const off: WorktreeRecoveryState = { enabled: false, days: 60, revision: "initial", snapshots: [] };
const snapshot = {
  id: "snapshot-a",
  path: "/managed/topic",
  repo: "/repos/project",
  savedAt: Date.UTC(2026, 10, 2),
};
let node: HTMLDivElement;
let root: Root;
const render = () => act(async () => root.render(<WorktreeRecoverySettings />));
const toggle = () => node.querySelector<HTMLInputElement>('[role="switch"]')!;
const button = (name: string) => {
  const match = [...node.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
};
const click = (element: HTMLElement) => act(async () => element.click());
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  node = document.createElement("div");
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

test("keeps collection off until the host confirms opt-in and saves the chosen idle age with the latest revision", async () => {
  const read = Promise.withResolvers<WorktreeRecoveryState>();
  const save = Promise.withResolvers<WorktreeRecoveryState>();
  request.getWorktreeRecovery.mockReturnValueOnce(read.promise);
  request.setWorktreeRecovery.mockReturnValueOnce(save.promise);
  await render();
  expect(toggle().disabled).toBe(true);
  expect(toggle().checked).toBe(false);
  const description = node.querySelector(
    `[id="${toggle().getAttribute("aria-describedby")}"]`,
  )?.textContent;
  expect(description).toContain("已显式跨宿主共享的项目会跳过");
  expect(description).toContain("无法检测其他宿主自行打开目录");
  expect(description).toContain("包括手动纳入的旧工作树");
  expect(description).toContain("保留完整可恢复副本，不保证释放磁盘空间");
  await act(async () => read.resolve(off));
  expect(node.textContent).not.toContain("纳入已有工作树");
  const collect = button("立即回收闲置工作树");
  expect(collect.disabled).toBe(true);
  await click(collect);
  await click(toggle());
  expect(request.setWorktreeRecovery).toHaveBeenCalledExactlyOnceWith({
    enabled: true,
    days: 60,
    revision: "initial",
  });
  expect(collect.disabled).toBe(true);
  expect(toggle().checked).toBe(false);
  await act(async () => save.resolve({ ...off, enabled: true, revision: "enabled" }));
  expect(toggle().checked).toBe(true);
  expect(collect.disabled).toBe(false);
  expect(request.collectOldWorktrees).not.toHaveBeenCalled();
  const select = node.querySelector("select")!;
  expect(Array.from(select.options, (option) => option.value)).toEqual(["30", "60", "90"]);
  request.setWorktreeRecovery.mockResolvedValueOnce({
    ...off,
    enabled: true,
    days: 90,
    revision: "aged",
  });
  await act(async () => {
    select.value = "90";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(request.setWorktreeRecovery).toHaveBeenLastCalledWith({
    enabled: true,
    days: 90,
    revision: "enabled",
  });
  expect(select.value).toBe("90");
  const countSelect = node.querySelectorAll("select")[1];
  expect(countSelect.value).toBe("0");
  request.setWorktreeRecovery.mockResolvedValueOnce({
    ...off,
    enabled: true,
    days: 90,
    revision: "counted",
    keepRecent: 3,
  });
  await act(async () => {
    countSelect.value = "3";
    countSelect.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(request.setWorktreeRecovery).toHaveBeenLastCalledWith({
    enabled: true,
    days: 90,
    revision: "aged",
    keepRecent: 3,
  });
  expect(countSelect.value).toBe("3");
});

test("adopts only the selected existing worktree and renders the candidate list returned by the host", async () => {
  const first = { path: "/managed/first", repo: "/repos/a" };
  const second = { path: "/managed/second", repo: "/repos/b" };
  const newlyEligible = { path: "/managed/third", repo: "/repos/a" };
  const reply = Promise.withResolvers<WorktreeRecoveryState>();
  request.getWorktreeRecovery.mockResolvedValueOnce({ ...off, candidates: [first, second] });
  request.adoptWorktreeForRecovery.mockReturnValueOnce(reply.promise).mockResolvedValueOnce({
    ...off,
    candidates: [],
  });
  await render();
  expect(node.textContent).toContain("每个工作树的闲置期从纳入时开始计算");
  const selected = button(`纳入回收管理 ${second.path}`);
  expect(selected.closest(".settings-center-form-row")?.textContent).toContain(second.repo);
  expect(request.adoptWorktreeForRecovery).not.toHaveBeenCalled();
  await click(selected);
  expect(selected.disabled).toBe(true);
  await click(button(`纳入回收管理 ${first.path}`));
  expect(request.adoptWorktreeForRecovery).toHaveBeenCalledExactlyOnceWith(second);
  await act(async () => reply.resolve({ ...off, candidates: [newlyEligible] }));
  expect(node.textContent).not.toContain(first.path);
  expect(node.querySelector('[role="status"]')?.textContent).toContain(second.path);
  await click(button(`纳入回收管理 ${newlyEligible.path}`));
  expect(request.adoptWorktreeForRecovery).toHaveBeenLastCalledWith(newlyEligible);
  expect(node.textContent).not.toContain("纳入已有工作树");
  expect(node.querySelector('button[aria-label^="纳入"]')).toBeNull();
  expect(toggle().checked).toBe(false);
  expect(request.setWorktreeRecovery).not.toHaveBeenCalled();
  expect(request.collectOldWorktrees).not.toHaveBeenCalled();
});

test("preserves candidates across policy, collection and restore replies that omit them, and accepts an explicit empty list", async () => {
  const candidate = { path: "/managed/legacy", repo: "/repos/project" };
  const on = { ...off, enabled: true, revision: "enabled" };
  request.getWorktreeRecovery.mockResolvedValueOnce({ ...off, candidates: [candidate] });
  request.setWorktreeRecovery
    .mockResolvedValueOnce(on)
    .mockResolvedValueOnce({ ...off, candidates: [] });
  request.collectOldWorktrees.mockResolvedValueOnce({
    state: { ...on, snapshots: [snapshot] },
    collected: 1,
    skipped: 0,
  });
  request.restoreWorktreeSnapshot.mockResolvedValueOnce(on);
  await render();
  const adopt = () => button(`纳入回收管理 ${candidate.path}`);
  await click(toggle());
  expect(adopt().disabled).toBe(false);
  await click(button("立即回收闲置工作树"));
  expect(adopt().disabled).toBe(false);
  await click(button(`恢复工作树 ${snapshot.path}`));
  expect(adopt().disabled).toBe(false);
  await click(toggle());
  expect(node.textContent).not.toContain("纳入已有工作树");
});

test("reloads eligibility after a rejected adoption without claiming success or automatically retrying", async () => {
  const candidate = { path: "/managed/legacy", repo: "/repos/project" };
  request.getWorktreeRecovery
    .mockResolvedValueOnce({ ...off, candidates: [candidate] })
    .mockResolvedValueOnce({ ...off, candidates: [] });
  request.adoptWorktreeForRecovery.mockRejectedValueOnce(new Error("工作树共享状态已变化"));
  await render();
  await click(button(`纳入回收管理 ${candidate.path}`));
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "工作树共享状态已变化",
  );
  expect(node.querySelector('[role="status"]')?.textContent).not.toContain("已将");
  await click(button("重新读取工作树回收设置"));
  expect(node.textContent).not.toContain("纳入已有工作树");
  expect(request.adoptWorktreeForRecovery).toHaveBeenCalledTimes(1);
});

test("reports host collection counts and restores the selected snapshot even after collection is disabled", async () => {
  const other = { ...snapshot, id: "snapshot-b", path: "/managed/second" };
  request.getWorktreeRecovery.mockResolvedValueOnce({ ...off, enabled: true });
  request.collectOldWorktrees.mockResolvedValueOnce({
    state: { ...off, snapshots: [snapshot, other] },
    collected: 1,
    skipped: 3,
  });
  const restore = Promise.withResolvers<WorktreeRecoveryState>();
  request.restoreWorktreeSnapshot.mockReturnValueOnce(restore.promise);
  await render();
  await click(button("立即回收闲置工作树"));
  expect(request.collectOldWorktrees).toHaveBeenCalledTimes(1);
  expect(node.querySelector('[role="status"]')?.textContent).toContain(
    "已回收 1 个工作树，跳过 3 个",
  );
  expect(node.textContent).toContain(snapshot.repo);
  expect(node.textContent).toContain(new Date(snapshot.savedAt).toLocaleString());
  expect(toggle().checked).toBe(false);
  const selected = button(`恢复工作树 ${other.path}`);
  await click(selected);
  expect(button("刷新工作树回收状态").disabled).toBe(true);
  await click(selected);
  expect(request.restoreWorktreeSnapshot).toHaveBeenCalledExactlyOnceWith(
    { id: other.id },
    { maxRequestTime: Infinity },
  );
  await act(async () => restore.resolve({ ...off, snapshots: [snapshot] }));
  expect(node.querySelectorAll('button[aria-label^="恢复工作树 "]')).toHaveLength(1);
  expect(button(`恢复工作树 ${snapshot.path}`).disabled).toBe(false);
  expect(node.querySelector('[role="status"]')?.textContent).toContain(other.path);
});

test("refreshes external snapshot, candidate and policy changes in place and excludes overlapping actions", async () => {
  const stale = { path: "/managed/legacy", repo: "/repos/project" };
  const latest = { ...snapshot, id: "new", path: "/managed/collected" };
  const reply = Promise.withResolvers<WorktreeRecoveryState>();
  request.getWorktreeRecovery
    .mockResolvedValueOnce({ ...off, candidates: [stale], snapshots: [snapshot] })
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(reply.promise);
  await render();
  const refresh = button("刷新工作树回收状态");
  await click(refresh);
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "offline",
  );
  const restore = button(`恢复工作树 ${snapshot.path}`);
  expect(restore.disabled).toBe(true);
  await click(refresh);
  expect(refresh.disabled).toBe(true);
  expect(restore.disabled).toBe(true);
  await click(refresh);
  await click(restore);
  expect(request.getWorktreeRecovery).toHaveBeenCalledTimes(3);
  expect(request.restoreWorktreeSnapshot).not.toHaveBeenCalled();
  const current: WorktreeRecoveryState = {
    ...off,
    enabled: true,
    days: 90,
    revision: "external",
    snapshots: [latest],
    candidates: [],
  };
  await act(async () => reply.resolve(current));
  expect(refresh.disabled).toBe(false);
  expect(node.textContent).not.toContain(snapshot.path);
  expect(node.textContent).not.toContain(stale.path);
  expect(button(`恢复工作树 ${latest.path}`).disabled).toBe(false);
  expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
  expect(node.querySelector('[role="status"]')?.textContent).toContain("已刷新");
  expect(toggle().checked).toBe(true);
  expect(node.querySelector("select")?.value).toBe("90");
  request.setWorktreeRecovery.mockResolvedValueOnce({ ...current, enabled: false });
  await click(toggle());
  expect(request.setWorktreeRecovery).toHaveBeenCalledExactlyOnceWith({
    enabled: false,
    days: 90,
    revision: "external",
  });
});

test("recovers from a failed read and reloads authoritative state after a rejected policy change", async () => {
  request.getWorktreeRecovery
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(off)
    .mockResolvedValueOnce({ ...off, revision: "current", days: 30 });
  request.setWorktreeRecovery.mockRejectedValueOnce(new Error("stale revision"));
  await render();
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "offline",
  );
  await click(button("重新读取工作树回收设置"));
  await click(toggle());
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "stale revision",
  );
  expect(toggle().checked).toBe(false);
  expect(toggle().disabled).toBe(true);
  await click(button("重新读取工作树回收设置"));
  expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
  request.setWorktreeRecovery.mockResolvedValueOnce({ ...off, enabled: true, days: 30 });
  await click(toggle());
  expect(request.setWorktreeRecovery).toHaveBeenLastCalledWith({
    enabled: true,
    days: 30,
    revision: "current",
  });
  expect(request.collectOldWorktrees).not.toHaveBeenCalled();
});
