import { expect, it, vi } from "vite-plus/test";
import { defaultDesktopNotifications } from "@shared/app/notifications.ts";
import { windowApprovals } from "@host/workspace/turns/windowApprovals.ts";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import { responseFeed } from "@host/app/mobile/responseFeed.ts";
import { isMobileCollaborators } from "@codexbun/mobile-protocol/chats";
import type { AgentRow } from "@shared/conversation/externalAgents.ts";

const path = "/project",
  id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const threads = [{ id, title: "Main" }];
const store = { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) };
const row: AgentRow = {
  name: "Atlas",
  profileId: "private",
  delegationId: "opaque",
  state: "completed",
  cancelRequested: false,
  canCheck: true,
  canContinue: true,
  task: "test",
  result: { text: "a".repeat(2047) + "🐇", truncated: false },
};
async function open() {
  const readCollaborators = vi.fn(() => [row, { ...row, recovered: true }]);
  const host = chatBridge(
    { readCollaborators, getProjectThreads: async () => ({ threads }), submitMessage: vi.fn() },
    store,
    vi.fn(),
  );
  const [project] = (await host.dispatch({ action: "projects" })) as { id: string }[];
  const [thread] = (await host.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  return { host, route: thread.id, readCollaborators };
}
it("reads collaborators only on demand with the resolved parent, bounded Unicode and no remote handles", async () => {
  const { host, route, readCollaborators } = await open();
  try {
    expect(readCollaborators).not.toHaveBeenCalled();
    await expect(host.dispatch({ action: "collaborators", route: id })).rejects.toThrow();
    const rows = await host.dispatch({ action: "collaborators", route, text: "other" });
    expect(readCollaborators).toHaveBeenCalledExactlyOnceWith(path, id);
    expect(rows).toEqual([
      {
        source: "a2a",
        name: "Atlas",
        state: "completed",
        task: "test",
        answer: "a".repeat(2047),
        partial: true,
      },
      { source: "a2a", name: "Atlas", state: "unknown" },
    ]);
    expect(isMobileCollaborators(rows)).toBe(true);
    expect(isMobileCollaborators([row])).toBe(false);
    expect(
      isMobileCollaborators([
        {
          name: "Peer",
          state: "running",
          effects: { coverage: "complete", files: 1, tools: 0, paths: [] },
        },
      ]),
    ).toBe(false);
  } finally {
    await host.close();
  }
});
it("shares only a validated outbound approval and retires both surfaces after one decision", async () => {
  const { host, route } = await open();
  const owner = new AbortController();
  const dismiss = vi.fn();
  const local = Promise.withResolvers<"deny">();
  const review = windowApprovals(
    () => local.promise,
    dismiss,
    owner.signal,
    (target, title, details, signal, present) =>
      host.approvals.reviewDelegation(
        target.workspacePath,
        target.threadId,
        title,
        details,
        signal,
        present,
        () => !signal.aborted,
      ),
  );
  const target = { workspacePath: path, threadId: id, kind: "a2a" as const };
  try {
    expect(await review.ask("Send", "bad\0", owner.signal, false, target)).toBe("deny");
    expect(host.approvals.list(path, id)).toEqual([]);
    const pending = review.ask("Send once", "destination\ncontent", owner.signal, false, target);
    const [approval] = host.approvals.list(path, id);
    expect(approval).toMatchObject({
      allowSession: false,
      title: "Send once",
      details: "destination\ncontent",
    });
    expect(await host.dispatch({ action: "projects" })).toMatchObject([
      { activities: [{ status: "approval", id: route }] },
    ]);
    const request = { action: "decideApproval", route, op: approval.id, text: "accept" };
    await expect(host.dispatch({ ...request, text: "acceptForSession" })).rejects.toThrow();
    await host.dispatch(request);
    expect(await pending).toBe("once");
    local.resolve("deny");
    expect(dismiss).toHaveBeenCalledTimes(1);
    await expect(host.dispatch(request)).rejects.toThrow();
    expect(host.approvals.delegationRequests()).toEqual([]);
    expect(((await host.dispatch({ action: "projects" })) as object[])[0]).not.toHaveProperty(
      "activities",
    );
  } finally {
    owner.abort();
    await host.close();
  }
});
it("honors subagent notification preferences and emits no conversation details", () => {
  const prefs = { ...defaultDesktopNotifications, subagents: false, completed: true };
  const feed = responseFeed(store, () => prefs);
  feed.delegated(path, id, "completed");
  expect(feed.snapshot().events).toEqual([]);
  prefs.subagents = true;
  feed.delegated(path, id, "completed");
  expect(feed.snapshot(false).events).toEqual([]);
  expect(feed.snapshot().events).toEqual([{ sequence: 1, status: "completed", subagent: true }]);
  prefs.questions = false;
  feed.delegated(path, id, "auth");
  expect(feed.snapshot().events).toHaveLength(1);
  prefs.questions = true;
  feed.delegated(path, id, "auth");
  expect(feed.snapshot().events.at(-1)).toEqual({
    sequence: 2,
    status: "question",
    subagent: true,
  });
});
it("observes only native children of the shared parent and drops late answers on close", async () => {
  const child = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
  const readMobileChildren = vi.fn(async () => [
    {
      id: child,
      name: "Native",
      state: "running" as const,
      effects: { coverage: "partial" as const, files: 1, tools: 3 },
      preview: "not an answer",
    },
    { id, name: "Other", state: "running" as const },
  ]);
  const host = chatBridge(
    {
      readCollaborators: () => [
        { ...row, name: "Native", state: "waiting-auth", preview: "challenge" },
      ],
      readMobileChildren,
      getProjectThreads: async () => ({ threads }),
      submitMessage: vi.fn(),
    },
    store,
    vi.fn(),
  );
  const [project] = (await host.dispatch({ action: "projects" })) as { id: string }[];
  const [thread] = (await host.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const request = { action: "collaborators", route: thread.id };
  host.observe({
    workspacePath: path,
    requestId: "r",
    event: { type: "childThreadsCreated", threadId: id, turnId: "turn", childThreadIds: [child] },
  });
  await expect(host.dispatch(request)).resolves.toEqual([
    {
      source: "native",
      name: "Native",
      state: "running",
      effects: { coverage: "partial", files: 1, tools: 3 },
    },
    { source: "a2a", name: "Native", state: "waiting-auth", task: "test" },
  ]);
  expect(readMobileChildren).toHaveBeenCalledWith(
    { workspacePath: path, parentThreadId: id, childIds: [child] },
    expect.any(AbortSignal),
  );
  const deferred = Promise.withResolvers<never[]>();
  readMobileChildren.mockReturnValueOnce(deferred.promise);
  const pending = host.dispatch(request);
  await expect(host.dispatch(request)).rejects.toThrow();
  await host.close();
  deferred.resolve([]);
  await expect(pending).rejects.toThrow();
});
