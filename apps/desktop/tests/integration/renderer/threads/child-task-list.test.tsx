// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ChildTaskList } from "@renderer/features/threads/components/activity/ChildTaskList";
import { getChildTasks } from "@renderer/services/conversations/childThreadStatus";
import type { ChildTasksSnapshot } from "@shared/conversation/childThreadStatus";

vi.mock("@renderer/services/conversations/childThreadStatus", () => ({
  getChildTasks: vi.fn(),
  stopChildTask: vi.fn(),
}));

test("combines conflict counts across 12-child batches and clears stale evidence on failure and route change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ids = Array.from({ length: 13 }, (_, index) => `child-${index}`);
  const done = {
    id: ids[0],
    state: "completed",
    result: { text: "Verified result", truncated: false },
  } as const;
  const first = { live: false, tasks: [done] };
  const second = { live: false, tasks: [], overlaps: [{ childId: ids[0], paths: 1 }] };
  const mock = vi.mocked(getChildTasks);
  const onOpen = async () => true;
  const render = (parentThreadId: string) =>
    root.render(
      <ChildTaskList
        ids={ids}
        workspacePath="root"
        parentThreadId={parentThreadId}
        visible
        onOpen={onOpen}
        restoreFocus={ids[0]}
      />,
    );
  try {
    mock.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await act(async () => render("parent-a"));
    const [start, end] = mock.mock.calls.map(([request]) => request);
    expect(start.childIds).toHaveLength(12);
    expect(end.childIds).toEqual([ids[12]]);
    expect(start.review).toMatchObject({ index: 0, count: 2 });
    expect(end.review).toEqual({ ...start.review, index: 1 });
    expect(host.textContent).toContain("子线程最新结果 · Verified result");
    expect(host.textContent).toContain("线程历史中发现 1 处同路径写入");

    mock.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(host.textContent).not.toMatch(/Verified result|同路径写入/);
    expect(host.textContent).toContain("状态未知");

    mock.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(host.textContent).toContain("子线程最新结果 · Verified result");

    const deferred = Promise.withResolvers<ChildTasksSnapshot>();
    mock
      .mockReturnValueOnce(deferred.promise)
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => render("parent-b"));
    await act(async () => {
      deferred.resolve({
        ...first,
        tasks: [{ ...done, result: { text: "Old route", truncated: false } }],
      });
    });
    expect(host.textContent).toContain("子线程最新结果 · Verified result");
    expect(host.textContent).not.toContain("Old route");

    const returning = Promise.withResolvers<ChildTasksSnapshot>();
    mock.mockReturnValueOnce(returning.promise).mockResolvedValueOnce({ live: false, tasks: [] });
    await act(async () => render("parent-a"));
    expect(host.textContent).not.toMatch(/Verified result|同路径写入/);
    await act(async () => returning.resolve({ live: false, tasks: [] }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    mock.mockReset();
    vi.unstubAllGlobals();
  }
});
