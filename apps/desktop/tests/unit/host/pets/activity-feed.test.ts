import { expect, test, vi } from "vite-plus/test";
import { createPetFeed, type PetCard } from "@host/app/pets/activityFeed.ts";

test("muting a card suppresses only its conversation preview until restored", () => {
  const publish = vi.fn<(cards: PetCard[]) => void>();
  const feed = createPetFeed(publish);
  const owner = { title: () => "测试", open: vi.fn() };
  const route = { workspacePath: "local-chat:temporary", threadId: "one" };
  feed.setVisible(true);
  feed.observe(owner, {
    ...route,
    requestId: "a",
    event: { type: "turn", turnId: "turn-a", threadId: "one" },
  });
  feed.observe(owner, {
    ...route,
    requestId: "b",
    event: { type: "turn", turnId: "turn-b", threadId: "two" },
  });
  const [other, muted] = publish.mock.lastCall![0];
  feed.muteCard(muted.key);
  expect(publish).toHaveBeenLastCalledWith([other]);
  expect(feed.activeRoutes()).toHaveLength(2);
  expect(feed.setMuted({ ...route, workspacePath: "local-chat:another" }, false)).toBe(false);
  expect(publish).toHaveBeenLastCalledWith([other, muted]);
  feed.clear();
});

test("separate window routes survive overlapping request IDs and expire with completed cards", () => {
  vi.useFakeTimers();
  const publish = vi.fn<(cards: PetCard[]) => void>();
  const a = { title: () => "第一项", open: vi.fn() };
  const b = { title: () => "第二项", open: vi.fn() };
  const feed = createPetFeed(publish);
  const route = { workspacePath: "project", requestId: "r" };
  const ids = { threadId: "thread", turnId: "turn" };
  try {
    feed.observe(a, { ...route, event: { type: "turn", ...ids } });
    feed.observe(b, { ...route, event: { type: "turn", ...ids } });
    expect(publish).not.toHaveBeenCalled();
    feed.setVisible(true);
    const [second, first] = publish.mock.lastCall![0];
    feed.observe(b, {
      ...route,
      event: {
        type: "fileApprovalRequested",
        ...ids,
        itemId: "i",
        changes: [],
        reason: null,
        approvalKey: "p",
      },
    });
    expect(publish.mock.lastCall![0][0].status).toBe("review");
    feed.open(second.key);
    expect(b.open).toHaveBeenCalledWith({ workspacePath: "project", threadId: "thread" });
    expect(a.open).not.toHaveBeenCalled();
    feed.observe(a, {
      ...route,
      event: { type: "message", ...ids, phase: "final_answer", text: "核对完成。" },
    });
    feed.observe(a, { ...route, event: { type: "completed", ...ids } });
    expect(publish.mock.lastCall![0][1].detail).toBe("核对完成。");
    expect(publish.mock.lastCall![0][1].status).toBe("completed");
    vi.advanceTimersByTime(15000);
    expect(publish.mock.lastCall![0].map((card) => card.key)).toEqual([second.key]);
    feed.open(first.key);
    expect(a.open).not.toHaveBeenCalled();
    feed.clear(b);
    expect(publish).toHaveBeenLastCalledWith([]);
  } finally {
    feed.clear();
    vi.useRealTimers();
  }
});
test("visible previews batch deltas, keep command streams separate, and defer to approvals", () => {
  vi.useFakeTimers();
  const publish = vi.fn<(cards: PetCard[]) => void>();
  const feed = createPetFeed(publish);
  const owner = { title: () => "测试", open: vi.fn() };
  const ids = { threadId: "thread", turnId: "turn", itemId: "first" };
  const send = (
    event: import("@shared/conversation/conversation.ts").DesktopConversationEvent["event"],
  ) => feed.observe(owner, { workspacePath: "project", requestId: "r", event });
  const latest = () => publish.mock.lastCall![0][0];
  try {
    feed.setVisible(true);
    send({ ...ids, type: "turn" });
    expect(latest().detail).toBe("正在思考");
    publish.mockClear();
    send({ ...ids, type: "delta", text: "第" });
    send({ ...ids, type: "delta", text: "一行" });
    vi.advanceTimersByTime(80);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(latest()).toMatchObject({ kind: "reply", detail: "第一行" });
    send({ ...ids, type: "commandOutputDelta", delta: "检查" });
    send({ ...ids, itemId: "second", type: "commandOutputDelta", delta: "其他" });
    send({ ...ids, type: "commandOutputDelta", delta: "通过" });
    vi.advanceTimersByTime(80);
    expect(latest()).toMatchObject({ kind: "command", detail: "检查通过" });
    send({
      ...ids,
      type: "fileApprovalRequested",
      approvalKey: "approval",
      changes: [],
      reason: null,
    });
    send({
      ...ids,
      type: "commandCompleted",
      command: "vp check",
      cwd: "project",
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "最终输出",
    });
    expect(latest().status).toBe("review");
    send({ ...ids, type: "fileApprovalClosed", approvalKey: "approval" });
    expect(latest().detail).toBe("已运行命令 · 最终输出");
    send({ ...ids, type: "delta", text: "新回复" });
    feed.setVisible(false);
    vi.advanceTimersByTime(100);
    feed.setVisible(true);
    expect(latest().detail).toBe("正在思考");
  } finally {
    feed.clear();
    vi.useRealTimers();
  }
});
