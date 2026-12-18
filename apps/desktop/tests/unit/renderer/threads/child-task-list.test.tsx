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
    const avatars = [...more.querySelectorAll(".child-agent-avatar")];
    expect(avatars).toHaveLength(2);
    expect(avatars[0].outerHTML).not.toBe(avatars[1].outerHTML);
    expect(snapshot).toHaveBeenCalledWith({ parentThreadId, workspacePath, childIds: ids });
    snapshot.mockResolvedValue({
      live: true,
      tasks: ids.map((id) => ({ id, state: "interrupted" })),
    });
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
    expect(host.textContent).toContain("本轮已中断");
    expect(host.textContent).not.toContain("停止本轮");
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
          key={parent}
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
    expect(overview.textContent).toBe("1 完成");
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
