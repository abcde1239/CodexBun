// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ChildTaskList } from "@renderer/features/threads/components/activity/ChildTaskList";
import { getChildTasks, stopChildTask } from "@renderer/services/conversations/childThreadStatus";

vi.mock("@renderer/services/conversations/childThreadStatus", () => ({
  getChildTasks: vi.fn(),
  stopChildTask: vi.fn(),
}));

test("reads visible children, follows a terminal receipt, and bounds bulk stops to the displayed turns", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ids = ["019a0000-0000-7000-8000-000000000002", "019a0000-0000-7000-8000-000000000003"];
  const parentThreadId = "019a0000-0000-7000-8000-000000000001",
    workspacePath = "D:/demo";
  const tasks = ids.map((id, index) => ({
    id,
    name: "Agent " + index,
    task: "Task " + index,
    state: "running" as const,
    activeTurnId: "turn-" + index,
  }));
  const snapshot = vi.mocked(getChildTasks).mockResolvedValue({ live: true, tasks });
  const stop = vi.mocked(stopChildTask).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const render = (visible: boolean, activityKey: string) =>
    act(async () =>
      root.render(
        <ChildTaskList
          {...{ ids, parentThreadId, workspacePath, visible, activityKey }}
          onOpen={async () => true}
        />,
      ),
    );
  try {
    await render(false, "");
    expect(snapshot).not.toHaveBeenCalled();
    await render(true, "");
    expect(host.textContent).not.toContain("Agent 0");
    expect(host.textContent).toContain("2 运行中");
    expect(host.textContent).not.toContain("停止本轮");
    expect(host.textContent).not.toContain("委派的任务");
    const more = host.querySelector<HTMLButtonElement>(".thread-summary-agent-overview")!;
    await act(async () => more.click());
    expect(host.textContent).toContain("委派的任务 · Task 0");
    expect(host.textContent).toContain("Agent 0");
    expect(host.textContent).not.toMatch(/刷新子任务状态|重新读取子任务/);
    const avatars = [...host.querySelectorAll(".thread-summary-agent-stack .child-agent-avatar")];
    expect(avatars).toHaveLength(2);
    expect(avatars[0].outerHTML).not.toBe(avatars[1].outerHTML);
    expect(snapshot).toHaveBeenCalledWith({ parentThreadId, workspacePath, childIds: ids });
    const afterStop = Promise.withResolvers<Awaited<ReturnType<typeof getChildTasks>>>();
    snapshot.mockReturnValueOnce(afterStop.promise);
    const button = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("停止全部"),
    )!;
    await act(async () => button.click());
    expect(stop.mock.calls.map(([r]) => r)).toEqual(
      ids.map((childThreadId, i) => ({
        parentThreadId,
        workspacePath,
        childThreadId,
        expectedTurnId: "turn-" + i,
      })),
    );
    expect(host.textContent).toContain("1/2");
    expect(host.textContent).not.toMatch(/停止本轮|停止全部|本轮已中断/);
    const interrupted = {
      live: true,
      tasks: ids.map((id) => ({ id, state: "interrupted" as const })),
    };
    await act(async () => afterStop.resolve(interrupted));
    expect(host.textContent).toContain("本轮已中断");
    expect(host.textContent).not.toContain("停止本轮");
    snapshot.mockResolvedValue(interrupted);
    await render(true, "new receipt");
    expect(snapshot).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  }
});

test("late child details never replace the visible summary or move focus to a different row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const child = "019a0000-0000-7000-8000-000000000002";
  const old = Promise.withResolvers<Awaited<ReturnType<typeof getChildTasks>>>();
  const onOpen = vi.fn(async () => true);
  vi.mocked(getChildTasks)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({
      live: false,
      tasks: [{ id: child, name: "Current task", state: "completed" }],
    });
  const render = (parent: string) =>
    act(async () =>
      root.render(
        <ChildTaskList
          ids={[child]}
          workspacePath="D:/demo"
          parentThreadId={parent}
          visible
          onOpen={onOpen}
        />,
      ),
    );
  try {
    await render("019a0000-0000-7000-8000-000000000001");
    await render("019a0000-0000-7000-8000-000000000003");
    const overview = host.querySelector<HTMLButtonElement>(".thread-summary-agent-overview")!;
    expect(overview.textContent).toContain("子智能体 · 1");
    expect(overview.textContent).toContain("1 完成");
    await act(async () => overview.click());
    const button = host.querySelector<HTMLButtonElement>(".thread-summary-child")!;
    button.focus();
    await act(async () =>
      old.resolve({ live: true, tasks: [{ id: child, name: "Old task", state: "running" }] }),
    );
    expect(host.textContent).toContain("Current task");
    expect(host.textContent).not.toContain("Old task");
    expect(document.activeElement).toBe(button);
    expect(onOpen).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  }
});

test("retries failed reads with the parent complete and stops polling on terminal evidence or exhaustion", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ids = ["child"];
  const running = {
    live: true,
    tasks: [{ id: ids[0], state: "running" as const, activeTurnId: "child-turn" }],
  };
  const completed = { live: true, tasks: [{ id: ids[0], state: "completed" as const }] };
  const read = vi.mocked(getChildTasks).mockResolvedValue(running);
  const render = (parentRunning: boolean, visible = true) =>
    act(async () =>
      root.render(
        <ChildTaskList
          {...{ ids, visible, parentRunning }}
          activityKey={parentRunning ? "parent-running" : "parent-completed"}
          workspacePath="root"
          parentThreadId="parent"
          restoreFocus={ids[0]}
          onOpen={async () => true}
        />,
      ),
    );
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  try {
    await render(true);
    expect(host.textContent).toContain("停止本轮");
    await render(false);
    expect(host.textContent).toContain("停止本轮");

    read.mockRejectedValueOnce(new Error("temporary unavailable")).mockResolvedValueOnce(completed);
    await advance(8_000);
    expect(host.textContent).toContain("状态未知");
    expect(host.textContent).not.toMatch(/停止本轮|本轮已完成/);
    await advance(8_000);
    expect(host.textContent).toContain("本轮已完成");
    await advance(40_000);
    expect(read).toHaveBeenCalledTimes(4);

    read.mockRejectedValue(new Error("persistent failure"));
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await advance(80_000);
    expect(read).toHaveBeenCalledTimes(8); // Initial failure plus three retries.
    expect(host.textContent).toContain("状态未知");

    await render(false, false);
    await render(false); // Reopening starts a fresh read and schedules a retry on failure.
    expect(read).toHaveBeenCalledTimes(9);
    await render(false, false);
    await advance(80_000);
    expect(read).toHaveBeenCalledTimes(9);
    read.mockResolvedValue(completed);
    await render(false);
    expect(host.textContent).toContain("本轮已完成");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.resetAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test.each(["parent switch", "summary hidden", "child turn replaced"])(
  "does not dispatch the next bulk stop after %s",
  async (change) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const ids = ["child-a", "child-b"];
    const read = vi.mocked(getChildTasks).mockResolvedValue({
      live: true,
      tasks: ids.map((id) => ({ id, state: "running", activeTurnId: `${id}-turn` })),
    });
    const oldStop = Promise.withResolvers<boolean>();
    const stop = vi.mocked(stopChildTask).mockReturnValueOnce(oldStop.promise);
    const render = (parentThreadId: string, visible = true) =>
      act(async () =>
        root.render(
          <ChildTaskList
            {...{ ids, parentThreadId, visible }}
            workspacePath="root"
            onOpen={async () => true}
            restoreFocus={ids[0]}
          />,
        ),
      );
    try {
      await render("parent-a");
      const bulk = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("停止全部"),
      )!;
      await act(async () => bulk.click());
      expect(stop).toHaveBeenCalledExactlyOnceWith({
        workspacePath: "root",
        parentThreadId: "parent-a",
        childThreadId: ids[0],
        expectedTurnId: `${ids[0]}-turn`,
      });
      if (change === "child turn replaced") {
        read.mockResolvedValue({
          live: true,
          tasks: [
            { id: ids[0], state: "interrupted" },
            { id: ids[1], state: "running", activeTurnId: "replacement-turn" },
          ],
        });
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        await act(async () => oldStop.resolve(true));
        expect(stop).toHaveBeenCalledTimes(1);
        expect(host.textContent).toContain("1/2");
        expect(host.textContent).toContain("停止本轮");
        return;
      }
      if (change === "parent switch") await render("parent-b");
      else await render("parent-a", false);

      const reopened = Promise.withResolvers<Awaited<ReturnType<typeof getChildTasks>>>();
      read.mockReturnValueOnce(reopened.promise);
      await render("parent-a");
      expect(host.textContent).not.toMatch(/停止本轮|停止全部/);
      const reads = read.mock.calls.length;
      await act(async () => oldStop.resolve(true));
      expect(stop).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(reads);
      expect(host.textContent).not.toMatch(/已确认|已中断/);
      await act(async () => reopened.resolve({ live: true, tasks: [] }));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.resetAllMocks();
      vi.unstubAllGlobals();
    }
  },
);
