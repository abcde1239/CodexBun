// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ChildTaskList } from "@renderer/features/threads/components/activity/ChildTaskList";
import { getChildTasks, stopChildTask } from "@renderer/services/conversations/childThreadStatus";
import type { ChildTasksSnapshot } from "@shared/conversation/childThreadStatus";

vi.mock("@renderer/services/conversations/childThreadStatus", () => ({
  getChildTasks: vi.fn(),
  stopChildTask: vi.fn(),
}));

const refresh = () => act(async () => document.dispatchEvent(new Event("visibilitychange")));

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
  const first = { generation: "route-a", live: false, tasks: [done] };
  const second = { ...first, tasks: [], overlaps: [{ childId: ids[0], paths: 1 }] };
  const mock = vi.mocked(getChildTasks);
  const queueReview = (generation: string) =>
    mock
      .mockResolvedValueOnce({ ...first, generation })
      .mockResolvedValueOnce({ ...second, generation });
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
    queueReview("route-a");
    await act(async () => render("parent-a"));
    const [start, end] = mock.mock.calls.map(([request]) => request);
    expect(start.childIds).toHaveLength(12);
    expect(end.childIds).toEqual([ids[12]]);
    expect(start.review).toMatchObject({ index: 0, count: 2 });
    expect(end.review).toEqual({ ...start.review, index: 1 });
    expect(host.textContent).toContain("子线程最新结果 · Verified result");
    expect(host.textContent).toContain("线程历史中发现 1 处同路径写入");

    mock.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("unavailable"));
    await refresh();
    expect(host.textContent).not.toMatch(/Verified result|同路径写入/);
    expect(host.textContent).toContain("状态未知");

    queueReview("route-a");
    await refresh();
    expect(host.textContent).toContain("子线程最新结果 · Verified result");

    const deferred = Promise.withResolvers<ChildTasksSnapshot>();
    mock.mockReturnValueOnce(deferred.promise);
    queueReview("route-b");
    await refresh();
    await act(async () => render("parent-b"));
    expect(host.textContent).toContain("子线程最新结果 · Verified result");

    const returning = Promise.withResolvers<ChildTasksSnapshot>();
    const emptyReturn = { generation: "returned-a", live: false, tasks: [] };
    mock
      .mockReturnValueOnce(returning.promise)
      .mockResolvedValueOnce({ ...emptyReturn, overlaps: [] });
    await act(async () => render("parent-a"));
    expect(host.textContent).not.toMatch(/Verified result|同路径写入/);
    const reads = mock.mock.calls.length;
    await act(async () => {
      deferred.resolve({
        ...first,
        tasks: [{ ...done, result: { text: "Old route", truncated: false } }],
      });
    });
    expect(host.textContent).not.toMatch(/Verified result|Old route|同路径写入/);
    expect(mock).toHaveBeenCalledTimes(reads);
    await act(async () => returning.resolve(emptyReturn));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    mock.mockReset();
    vi.unstubAllGlobals();
  }
});

test("requires one generation across 49 children, then includes verified overflow in bulk stop", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ids = Array.from({ length: 49 }, (_, index) => `child-${index}`);
  const read = vi.mocked(getChildTasks);
  const render = () =>
    root.render(
      <ChildTaskList
        ids={ids}
        workspacePath="root"
        parentThreadId="parent"
        visible
        onOpen={async () => true}
        restoreFocus={ids[0]}
      />,
    );
  const runningChild = (id: string, name: string) => ({
    id,
    name,
    state: "running" as const,
    activeTurnId: `${id}-turn`,
  });
  const stop = vi.mocked(stopChildTask).mockResolvedValue(true);
  const respond = (
    mode: "invalid review" | "different generation" | "missing generation" | "valid",
  ) =>
    read.mockImplementation(async ({ review, childIds }) => {
      const overflow = !review;
      let generation: string | undefined = "generation-a";
      if (overflow && mode === "different generation") generation = "generation-b";
      if (overflow && mode === "missing generation") generation = undefined;
      return {
        live: true,
        generation,
        tasks:
          overflow || review.index === 0
            ? [runningChild(childIds[0], `${mode} ${childIds[0]}`)]
            : [],
        ...(mode !== "invalid review" && review?.index === 3 ? { overlaps: [] } : {}),
      };
    });
  try {
    respond("invalid review");
    await act(async () => render());
    expect(read).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain("状态未知");
    expect(host.textContent).not.toMatch(/invalid review|停止本轮|停止全部/);

    respond("valid");
    await refresh();
    const requests = read.mock.calls.slice(4).map(([request]) => request);
    expect(requests.map(({ review }) => review?.index)).toEqual([0, 1, 2, 3, undefined]);
    expect(requests[0].review?.id).not.toBe(read.mock.calls[0][0].review?.id);
    expect(requests[4].childIds).toEqual([ids[48]]);
    expect(host.textContent).toContain("停止全部活动子任务（2）");

    for (const mode of ["different generation", "missing generation"] as const) {
      const previousReads = read.mock.calls.length;
      respond(mode);
      await refresh();
      expect(read).toHaveBeenCalledTimes(previousReads + 5);
      expect(host.textContent).toContain("状态未知");
      expect(host.textContent).not.toMatch(/valid child|generation child|停止本轮|停止全部/);
    }

    respond("valid");
    await refresh();
    const rows = host.querySelectorAll(".thread-summary-children li");
    expect(rows[0].textContent).toMatch(/valid child-0.*停止本轮/);
    expect(rows[48].textContent).toMatch(/valid child-48.*停止本轮/);
    const bulk = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("停止全部活动子任务（2）"),
    )!;
    await act(async () => bulk.click());
    expect(stop.mock.calls.map(([request]) => request)).toEqual(
      [ids[0], ids[48]].map((childThreadId) => ({
        workspacePath: "root",
        parentThreadId: "parent",
        childThreadId,
        expectedTurnId: `${childThreadId}-turn`,
      })),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    read.mockReset();
    stop.mockReset();
    vi.unstubAllGlobals();
  }
});
