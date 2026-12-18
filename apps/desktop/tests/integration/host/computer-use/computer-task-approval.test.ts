import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { ComputerApprovalAnswer } from "@codexbun/mobile-protocol/computerApproval";
import { createCommandApprovals } from "@host/codex/turns/commandApprovals.ts";
import { DesktopToolError, type ComputerRecipient } from "@host/platform/toolContract.ts";
import type { ComputerTarget } from "@host/platform/computer/target.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createComputerTaskGrantStore } from "@host/workspace/threads/store/computerTaskGrants.ts";
import { createComputerSessionGrants } from "@host/workspace/turns/computerSessionGrants.ts";
import {
  createComputerTaskController,
  type ComputerPermissionPolicy,
} from "@host/workspace/turns/computerTaskController.ts";
import type {
  AuthorizeComputerAction,
  ComputerActionRequest,
} from "@host/tools/computer/windowRequest.ts";
import type {
  DecideCommandApproval,
  DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";

const roots: string[] = [];
const thread = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const recipient = { id: "provider:model", label: "Provider · Model", reusable: true as const };
const report: ComputerTarget = {
  id: "instance-1",
  stableId: "signed-report-app",
  contextId: "account-1/document-1",
  label: "Report window",
};
const once = { version: 1, scope: "once" } as const;
const task = { version: 1, scope: "task" } as const;
const chat = { version: 1, scope: "chat" } as const;
const session = { version: 1, scope: "session" } as const;
const sessionRecipient = { ...recipient, sessionId: "engine-generation-1" };

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(cwdSuffix = "") {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-task-approval-")));
  roots.push(path);
  const files = new Map<string, unknown>();
  const grants = createComputerTaskGrantStore(path, {
    readJson: (file) => files.get(file),
    write: (file, data) => files.set(file, data),
    withLock: (_file, operation) => operation(),
  });
  const sessionGrants = createComputerSessionGrants();
  const foreground = new AbortController();
  const recipientLifetime = new AbortController();
  const effects = vi.fn();
  const events: DesktopConversationEvent[] = [];
  let activeThread = thread;
  let sequence = 0;
  const workspace = { path, name: "Project" };
  let active:
    | { workspace: typeof workspace; requestId: string; computerPermissionMode: string }
    | undefined;
  let runner: (authorize: AuthorizeComputerAction) => Promise<void>;
  const controller = createComputerTaskController({
    grants,
    sessionGrants,
    foregroundSignal: () => foreground.signal,
    ownsSubmission: (submission) => submission === active,
    ownedThreadId: () => activeThread,
    engineCwd: () => path + cwdSuffix,
    publish: (message) => events.push(message),
  });
  function read(authorize: AuthorizeComputerAction, target = report) {
    return authorize({
      command: "Read report",
      reason: "Read visible report",
      computerTarget: target,
      taskKey: "report-read",
      approval: {
        version: 1,

        target: target.label,
        capabilities: ["read"],
        scopes: ["once", "task", "chat"],
      },
    });
  }
  function start(
    code?: typeof runner,
    chatMode = "auto-review",
    model: ComputerRecipient = recipient,
    observeOnly = false,
    policy?: ComputerPermissionPolicy,
  ) {
    runner =
      code ??
      (async (authorize) => {
        const guard = await read(authorize);
        guard?.();
        effects();
      });
    const submission = {
      workspace,
      requestId: `op-${++sequence}`,
      computerPermissionMode: chatMode,
      observeOnly,
    };
    active = submission;
    const result = controller.runDirect(
      submission,
      `turn-${sequence}`,
      foreground.signal,
      model,
      (authorize) => runner(authorize),
      recipientLifetime.signal,
      policy,
    );
    void result.catch(() => {});
    return {
      result,
      async approval(index = 0) {
        const get = () =>
          events.filter(
            (message) =>
              message.requestId === submission.requestId &&
              message.event.type === "commandApprovalRequested",
          )[index]?.event;
        await vi.waitFor(() => expect(get()).toBeDefined());
        const event = get();
        if (event?.type !== "commandApprovalRequested") throw new Error("Missing approval");
        const { threadId, turnId, itemId, approvalKey } = event;
        const base = {
          workspacePath: path,
          requestId: submission.requestId,
          threadId,
          turnId,
          itemId,
          approvalKey,
        };
        return {
          event,
          decide(
            decision: DecideCommandApproval["decision"],
            computerApproval?: ComputerApprovalAnswer,
          ) {
            return controller.decide(active, {
              ...base,
              decision,
              ...(computerApproval && { computerApproval }),
            });
          },
        };
      },
      cancel: () =>
        controller.cancel(submission, { workspacePath: path, requestId: submission.requestId }),
    };
  }
  return {
    path,
    files,
    grants,
    sessionGrants,
    events,
    effects,
    start,
    read,
    foreground,
    recipientLifetime,
    direct() {
      const submission = {
        workspace,
        requestId: "direct",
        computerPermissionMode: "request-approval",
      };
      active = submission;
      const turnGrants = new Set<string>();
      return async (
        action: "ax" | "screenshot" | "vision" | "navigate" | "submit",
        {
          model = recipient,
          target = report,
          session = "pinned",
          turnId = "turn",
          decision = "accept" as "accept" | "decline",
        } = {},
      ) => {
        const previousEffects = effects.mock.calls.length;
        const startAt = events.length;
        const work = controller.runDirect(
          submission,
          turnId,
          foreground.signal,
          model,
          async (authorize, signal) => {
            const guard = await authorize(
              {
                command: "inspect",
                reason: "read",
                taskKey: session,
                computerTarget: target,
                turnGrants,
                approval: {
                  version: 1,

                  target: "window",
                  scopes: ["once", "task"],
                  capabilities:
                    action === "screenshot"
                      ? ["screenshot", "read"]
                      : action === "ax"
                        ? ["read"]
                        : action === "vision"
                          ? ["screenshot"]
                          : [action],
                },
              },
              signal,
            );
            guard?.();
            effects();
          },
        );
        await vi.waitFor(
          () =>
            expect(
              events
                .slice(startAt)
                .some((message) => message.event.type === "commandApprovalRequested") ||
                effects.mock.calls.length > previousEffects,
            ).toBe(true),
          { interval: 5 },
        );
        const event = events
          .slice(startAt)
          .find((message) => message.event.type === "commandApprovalRequested")?.event;
        if (event?.type === "commandApprovalRequested") {
          const { threadId, turnId, itemId, approvalKey } = event;
          controller.decide(submission, {
            workspacePath: path,
            requestId: submission.requestId,
            threadId,
            turnId,
            itemId,
            approvalKey,
            decision,
            ...(decision === "accept" && {
              computerApproval: event.computerApproval?.scopes.includes("task") ? task : once,
            }),
          });
        }
        if (decision === "decline") await expect(work).rejects.toMatchObject({ code: "declined" });
        else await work;
        return event?.type === "commandApprovalRequested"
          ? { ...event.computerApproval, reason: event.reason }
          : undefined;
      };
    },
    setThread: (id: string) => {
      activeThread = id;
    },
  };
}

test.each(["auto-review", "request-approval", "full-access", "read-only"])(
  "%s still requires a capability decision in the original turn",
  async (mode) => {
    const f = fixture();
    const run = f.start(undefined, mode);
    const approval = await run.approval();
    expect(approval.event).toMatchObject({
      threadId: thread,
      turnId: "turn-1",
      itemId: expect.stringMatching(/^computer-/),
      computerApproval: { capabilities: ["read"], recipient: recipient.label },
    });
    expect(f.effects).not.toHaveBeenCalled();
    expect(() => approval.decide("acceptForSession")).toThrow();
    approval.decide("accept", once);
    expect(() => approval.decide("accept", once)).toThrow();
    await expect(run.result).resolves.toBeUndefined();
    expect(f.effects).toHaveBeenCalledOnce();
    expect(f.grants.list().rows).toEqual([]);
  },
);

test("verified full access skips the card and rechecks target and policy before dispatch", async () => {
  const f = fixture();
  let enabled = true;
  const revalidate = vi.fn(async () => {});
  const check = () => {
    if (!enabled) throw new DesktopToolError("not_allowed");
  };
  const work = (withdrawing: boolean) =>
    f.start(
      async (authorize) => {
        const guard = await authorize({
          command: "Observe the report",
          reason: "Verify the report is ready",
          computerTarget: report,
          revalidate,
          approval: { version: 1, target: report.label, scopes: ["once"], capabilities: ["read"] },
        });
        if (withdrawing) enabled = false;
        guard?.();
        f.effects();
      },
      "full-access",
      recipient,
      false,
      { fullAccess: check },
    ).result;
  await expect(work(false)).resolves.toBeUndefined();
  await expect(work(true)).rejects.toMatchObject({ code: "not_allowed" });
  expect(revalidate).toHaveBeenCalledTimes(2);
  expect(f.effects).toHaveBeenCalledOnce();
});

test("full access preserves observe-only and verified observation recipient guards", async () => {
  const f = fixture();
  const work = async (authorize: AuthorizeComputerAction) => {
    (
      await authorize({
        command: "Click",
        reason: "Submit",
        approval: { version: 1, target: report.label, scopes: ["once"], capabilities: ["submit"] },
      })
    )?.();
    f.effects();
  };
  await expect(
    f.start(work, "full-access", recipient, true, { fullAccess: () => {} }).result,
  ).rejects.toMatchObject({
    code: "not_allowed",
  });
  await expect(
    f.start(undefined, "full-access", { ...recipient, id: "" }, false, { fullAccess: () => {} })
      .result,
  ).rejects.toThrow("无法确认电脑观测的模型接收方。");
  expect(f.effects).not.toHaveBeenCalled();
});

test("automatic review delegates once per chat and connection but reviews each action", async () => {
  const f = fixture();
  const confirm = vi.fn(async () => true);
  const review = vi.fn(async (): Promise<"allow" | "deny" | "uncertain"> => "allow");
  const policy = { autoReview: { model: "Review Model", confirm, review } };
  const run = () => f.start(undefined, "auto-review", sessionRecipient, false, policy);
  await expect(run().result).resolves.toBeUndefined();
  await expect(run().result).resolves.toBeUndefined();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(recipient.label, expect.any(AbortSignal));
  expect(review).toHaveBeenCalledTimes(2);
  expect(review).toHaveBeenLastCalledWith(
    { target: report.label, command: "Read report", capabilities: ["read"] },
    expect.any(AbortSignal),
  );
  expect(f.events.some(({ event }) => event.type === "commandApprovalRequested")).toBe(false);
  review.mockResolvedValueOnce("deny");
  await expect(run().result).rejects.toMatchObject({ code: "declined" });
  expect(f.effects).toHaveBeenCalledTimes(2);
  review.mockRejectedValueOnce(new Error("reviewer disconnected"));
  const fallback = run();
  const card = await fallback.approval();
  expect(card.event.computerApproval).toMatchObject({ scopes: ["once"], capabilities: ["read"] });
  expect(() => card.decide("accept", task)).toThrow();
  card.decide("accept", once);
  await fallback.result;
  expect(review).toHaveBeenCalledTimes(4);
  expect(confirm).toHaveBeenCalledOnce();
  f.setThread("bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
  await expect(run().result).resolves.toBeUndefined();
  expect(confirm).toHaveBeenCalledTimes(2);
});

test("declining or revoking the review delegation blocks the proposed action", async () => {
  const f = fixture();
  const confirm = vi.fn(async () => false);
  const review = vi.fn(async () => "allow" as const);
  const policy = { autoReview: { model: "Review Model", confirm, review } };
  const run = () => f.start(undefined, "auto-review", sessionRecipient, false, policy);
  await expect(run().result).rejects.toMatchObject({ code: "declined" });
  expect(review).not.toHaveBeenCalled();
  confirm.mockResolvedValue(true);
  const result = Promise.withResolvers<"allow">();
  review.mockImplementationOnce(() => result.promise);
  const pending = run();
  await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
  const [delegation] = f.sessionGrants.list();
  expect(delegation).toMatchObject({
    kind: "review-delegation",
    scope: "session",
    recipientLabel: "Review Model",
  });
  expect(f.sessionGrants.revoke({ id: delegation.id })).toBe(true);
  result.resolve("allow");
  await expect(pending.result).rejects.toMatchObject({ name: "AbortError" });
  expect(f.effects).not.toHaveBeenCalled();
  await expect(run().result).resolves.toBeUndefined();
  expect(confirm).toHaveBeenCalledTimes(3);
});

test("manual computer approval uses the workspace identity even with a trailing separator", async () => {
  const f = fixture("/");
  const observeApproval = vi.fn();
  const run = f.start(undefined, "request-approval", recipient, false, { observeApproval });
  const card = await run.approval();
  expect(f.effects).not.toHaveBeenCalled();
  card.decide("accept", once);
  await run.result;
  expect(f.effects).toHaveBeenCalledOnce();
  expect(observeApproval.mock.calls.map(([event]) => event.type)).toEqual([
    "commandApprovalRequested",
    "commandApprovalClosed",
  ]);
});

test("reviewer outages require a fresh one-time decision for each operation", async () => {
  const f = fixture();
  const confirm = vi.fn(async () => true);
  const review = vi.fn(async () => "unavailable" as const);
  const policy = { autoReview: { model: "Review Model", confirm, review, state: {} } };
  const run = () => f.start(undefined, "auto-review", sessionRecipient, false, policy);
  const first = run();
  (await first.approval()).decide("accept", once);
  await expect(first.result).resolves.toBeUndefined();
  const second = run();
  const card = await second.approval();
  expect(card.event.computerApproval?.scopes).toEqual(["once"]);
  card.decide("decline");
  await expect(second.result).rejects.toMatchObject({ code: "declined" });
  expect(f.effects).toHaveBeenCalledOnce();
  expect(review).toHaveBeenCalledOnce();
});

test("remembered read requires the exact chat, application, account/document, and recipient", async () => {
  const f = fixture();
  const first = f.start();
  (await first.approval()).decide("accept", chat);
  await first.result;
  await expect(
    f.start(async (authorize) => {
      (await f.read(authorize, { ...report, id: "instance-2" }))?.();
    }).result,
  ).resolves.toBeUndefined();
  for (const [site, model] of [
    [{ ...report, contextId: "account-2/document-1" }, recipient],
    [{ ...report, stableId: "replacement" }, recipient],
    [report, { id: "other-provider:model", label: "Other Model" }],
  ] as const) {
    const other = f.start(
      async (authorize) => {
        (await f.read(authorize, site))?.();
      },
      "auto-review",
      model,
    );
    (await other.approval()).decide("decline");
    await expect(other.result).rejects.toMatchObject({ code: "declined" });
  }
  f.setThread("bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
  const otherThread = f.start();
  (await otherThread.approval()).decide("decline");
  await expect(otherThread.result).rejects.toMatchObject({ code: "declined" });
});

test("old records are visible and revocable but cannot authorize either scope", async () => {
  const f = fixture();
  const id = "aaaaaaaa-0000-0000-0000-bbbbbbbbbbbb";
  f.files.set(join(f.path, "computer-task-grants.json"), [
    { id, label: "Report", kind: "app", targetId: report.stableId },
  ]);
  expect(f.grants.list().rows).toMatchObject([{ id, needsReauthorization: true }]);
  expect(f.grants.promoteCapability({ id })).toBe(false);
  const run = f.start();
  (await run.approval()).decide("decline");
  await expect(run.result).rejects.toMatchObject({ code: "declined" });
  expect(f.grants.revoke({ id })).toBe(true);
});

test("revoking a remembered capability closes a pending upgrade and invalidates its answer", async () => {
  const f = fixture();
  const stored = f.start();
  (await stored.approval()).decide("accept", chat);
  await stored.result;
  const running = f.start(async (authorize) => {
    const read = await f.read(authorize);
    const focus = await authorize({
      command: "Focus",
      reason: "Restore window",
      computerTarget: report,
      approval: {
        version: 1,

        target: report.label,
        capabilities: ["focus"],
        scopes: ["once"],
      },
    });
    read?.();
    focus?.();
    f.effects();
  });
  const pending = await running.approval();
  const id = f.grants.list().rows[0]!.id;
  expect(f.grants.revoke({ id })).toBe(true);
  expect(() => pending.decide("accept", once)).toThrow();
  await expect(running.result).rejects.toMatchObject({ name: "AbortError" });
  expect(f.effects).toHaveBeenCalledOnce();
});

test("the real thread store keeps v1 grants across reopen and never writes the legacy file", () => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-capability-v1-")));
  roots.push(path);
  const root = join(path, "thread-store");
  mkdirSync(root);
  const legacyFile = join(root, "computer-task-grants.json");
  const legacy = [
    {
      id: "aaaaaaaa-0000-0000-0000-bbbbbbbbbbbb",
      kind: "session",
      label: "Old chat",
      workspacePath: path,
      threadId: thread,
    },
  ];
  writeFileSync(legacyFile, JSON.stringify(legacy));
  const open = () => createThreadStore(root).computerTaskGrants;
  const key = {
    stableTargetId: report.stableId!,
    contextId: report.contextId!,
    capability: "read" as const,
    recipientId: recipient.id,
  };
  expect(open().findCapability(path, thread, key)).toBeUndefined();
  const id = open().rememberCapability({
    ...key,
    workspacePath: path,
    threadId: thread,
    scope: "chat",
    label: report.label,
    recipientLabel: recipient.label,
  });
  expect(open().findCapability(path, thread, key)).toBe(id);
  expect(open().list().rows).toMatchObject([
    { kind: "capability", scope: "chat", recipientLabel: recipient.label },
    { kind: "session", needsReauthorization: true },
  ]);
  expect(JSON.parse(readFileSync(legacyFile, "utf8"))).toEqual(legacy);
  expect(open().promoteCapability({ id })).toBe(true);
  expect(open().findCapability(path, "other-chat", key)).toEqual(expect.any(String));
  expect(
    open().findCapability(path, "other-chat", { ...key, contextId: "other document" }),
  ).toBeUndefined();
});

test("an ordinary engine command cannot use the computer approval decision", async () => {
  const f = fixture();
  const ref = { threadId: thread, turnId: "ordinary-turn", itemId: "ordinary-item" };
  const shown =
    Promise.withResolvers<
      Extract<
        import("@shared/conversation/conversation.ts").CommandApprovalEvent,
        { type: "commandApprovalRequested" }
      >
    >();
  const approvals = createCommandApprovals(f.path, undefined, (event) => {
    if (event.type === "commandApprovalRequested") shown.resolve(event);
  });
  const result = vi.fn();
  approvals.bind(ref.turnId);
  const params = { ...ref, cwd: f.path, command: "dir", reason: "List directory" };
  approvals.request({ params }, result, f.foreground.signal, thread);
  const { approvalKey } = await shown.promise;
  const decision = { ...ref, workspacePath: f.path, requestId: "ordinary", approvalKey };
  expect(() =>
    approvals.decide({ ...decision, decision: "accept", computerApproval: once }),
  ).toThrow();
  approvals.decide({ ...decision, decision: "accept" });
  await vi.waitFor(() => expect(result).toHaveBeenCalledWith("accept"));
});

test("switching thread or cancelling an open card prevents late authorization", async () => {
  const f = fixture();
  const first = f.start();
  const pending = await first.approval();
  f.setThread("bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
  expect(() => pending.decide("accept", once)).toThrow();
  expect(first.cancel()).toEqual({ requested: true });
  await expect(first.result).rejects.toMatchObject({ name: "AbortError" });
  expect(f.effects).not.toHaveBeenCalled();
  expect(f.events.some(({ event }) => event.type === "commandApprovalClosed")).toBe(true);
});

test("approved screenshots and AX share read consent across the turn", async () => {
  const scenario = fixture();
  const call = scenario.direct();
  expect(await call("screenshot")).toMatchObject({ scopes: ["once", "task"] });
  for (let i = 2; i <= 12; i++) {
    expect(await call("ax")).toBeUndefined();
    expect(await call("screenshot")).toBeUndefined();
  }
  expect(await scenario.direct()("ax")).toBeDefined();
  expect(scenario.effects).toHaveBeenCalledTimes(24);
});

test("task consent binds the recipient, session, target instance and site; submissions stay single use", async () => {
  const call = fixture().direct();
  expect(await call("navigate")).toMatchObject({ scopes: ["once", "task"] });
  expect(await call("navigate")).toBeUndefined();
  expect(await call("ax")).toMatchObject({ capabilities: ["read"] });
  expect(await call("ax")).toBeUndefined();
  for (const options of [
    { model: { ...recipient, id: "other" } },
    { target: { ...report, contextId: "https://other.example" } },
    { target: { ...report, id: "instance-2" } },
    { session: "second session" },
    { turnId: "another turn" },
  ]) {
    expect(await call("ax", options)).toMatchObject({ scopes: ["once", "task"] });
    expect(await call("ax", options)).toBeUndefined();
  }
  expect(await call("submit")).toMatchObject({ scopes: ["once"] });
  expect(await call("submit")).toMatchObject({ scopes: ["once"] });
});

test("a mixed capture asks only for missing consent and denial does not authorize the action", async () => {
  const scenario = fixture();
  const call = scenario.direct();
  expect(await call("vision")).toMatchObject({ capabilities: ["screenshot"] });
  expect(await call("screenshot", { decision: "decline" })).toMatchObject({
    capabilities: ["read"],
  });
  expect(scenario.effects).toHaveBeenCalledTimes(1);
  expect(await call("screenshot")).toMatchObject({ capabilities: ["read"] });
  expect(await call("screenshot")).toBeUndefined();
  expect(await call("ax")).toBeUndefined();
});

test("observation-only tasks reject writes and require a verified observation recipient", async () => {
  const scenario = fixture();
  const write = scenario.start(
    async (authorize) => {
      await authorize({
        command: "submit",
        reason: "submit",
        approval: {
          version: 1,

          target: report.label,
          capabilities: ["submit"],
          scopes: ["once"],
        },
      });
      scenario.effects();
    },
    "full-access",
    recipient,
    true,
  );
  await expect(write.result).rejects.toMatchObject({ code: "not_allowed" });
  const unknownRecipient = scenario.start(undefined, "full-access", { ...recipient, id: "" }, true);
  await expect(unknownRecipient.result).rejects.toThrow("无法确认电脑观测的模型接收方。");
  expect(scenario.events).toHaveLength(0);
  expect(scenario.effects).not.toHaveBeenCalled();
});

function sessionAction(
  capabilities: ComputerActionRequest["approval"]["capabilities"],
  overrides: Partial<
    Pick<ComputerActionRequest, "oneShot" | "computerTarget" | "sessionBinding" | "revalidate">
  > = {},
): ComputerActionRequest {
  return {
    command: "operate the report",
    reason: "operate the report",
    computerTarget: report,
    sessionBinding: { kind: "target", scope: "native:instance-1:account-1/document-1" },
    revalidate: async () => {},
    approval: { version: 1, target: report.label, capabilities, scopes: ["once", "session"] },
    ...overrides,
  };
}

test("session consent is reused across turns only for the same route, recipient connection and capability", async () => {
  const f = fixture();
  const read = sessionAction(["read"]);
  const act = (operation = read, model = sessionRecipient) =>
    f.start(async (authorize) => (await authorize(operation))?.(), "request-approval", model);
  const first = act();
  expect((await first.approval()).event).toMatchObject({
    computerApproval: { scopes: ["once", "session"] },
  });
  (await first.approval()).decide("accept", session);
  await first.result;
  const [row] = f.sessionGrants.list();
  expect(row).toMatchObject({ scope: "session", capability: "read", threadId: thread });
  expect(f.files.size).toBe(0);
  expect(f.grants.promoteCapability({ id: row!.id })).toBe(false);
  await act().result;
  for (const next of [
    () => act(sessionAction(["screenshot"])),
    () => act(sessionAction(["read"], { oneShot: true })),
    () => act(sessionAction(["read"], { revalidate: undefined })),
    () =>
      act(sessionAction(["read"], { computerTarget: { ...report, contextId: "other-document" } })),
    () => act(read, { ...sessionRecipient, sessionId: "engine-generation-2" }),
    () => act(read, { ...sessionRecipient, id: "other provider" }),
    () => {
      f.setThread("bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb");
      return act();
    },
  ]) {
    const attempt = next();
    (await attempt.approval()).decide("accept", once);
    await attempt.result;
  }
  const navigate = act(sessionAction(["navigate"]));
  const navigationApproval = await navigate.approval();
  expect(navigationApproval.event).toMatchObject({ computerApproval: { scopes: ["once"] } });
  navigationApproval.decide("accept", once);
  await navigate.result;
  expect(f.sessionGrants.list()).toEqual([row]);
  f.recipientLifetime.abort();
  expect(f.sessionGrants.list()).toEqual([]);
});

test("same discovery scope can share consent, but a changed filter or one-time approval does not persist", async () => {
  const f = fixture();
  const list = (scope: string) =>
    sessionAction(["discover-titles"], {
      sessionBinding: { kind: "discovery", scope },
      computerTarget: undefined,
      revalidate: undefined,
    });
  const act = (scope: string) =>
    f.start(async (authorize) => (await authorize(list(scope)))?.(), undefined, sessionRecipient);
  const first = act("native:list_windows:Chrome");
  (await first.approval()).decide("accept", once);
  await first.result;
  const second = act("native:list_windows:Chrome");
  (await second.approval()).decide("accept", session);
  await second.result;
  await act("native:list_windows:Chrome").result;
  const other = act("native:list_windows:Explorer");
  (await other.approval()).decide("accept", once);
  await other.result;
  expect(f.sessionGrants.list()).toHaveLength(1);
});

test("revoking a reused read cancels a pending mixed-action approval before effects", async () => {
  const f = fixture();
  const act = (action: ComputerActionRequest) =>
    f.start(
      async (authorize) => {
        (await authorize(action))?.();
        f.effects();
      },
      undefined,
      sessionRecipient,
    );
  const read = act(sessionAction(["read"]));
  (await read.approval()).decide("accept", session);
  await read.result;
  const [row] = f.sessionGrants.list();
  const mixed = act(sessionAction(["read", "submit"]));
  const approval = await mixed.approval();
  expect(approval.event).toMatchObject({
    computerApproval: { capabilities: ["submit"], scopes: ["once"] },
  });
  expect(f.sessionGrants.revoke({ id: row!.id })).toBe(true);
  expect(() => approval.decide("accept", once)).toThrow();
  await expect(mixed.result).rejects.toThrow("已撤销");
  expect(f.effects).toHaveBeenCalledOnce();
  const next = act(sessionAction(["read"]));
  (await next.approval()).decide("accept", once);
  await next.result;
  expect(f.sessionGrants.list()).toEqual([]);
});

test("mobile reviewer delegation is not reused by another device or by desktop", async () => {
  const f = fixture();
  const confirm = vi.fn(async () => true);
  const review = vi.fn(async () => "allow" as const);
  const binding = vi.fn(async () => "phone-a");
  const mobile = { model: "Review Model", confirm, review, channel: "mobile" as const, binding };
  const run = (policy: ComputerPermissionPolicy) =>
    f.start(undefined, "auto-review", sessionRecipient, false, policy).result;
  await run({ autoReview: mobile });
  await run({ autoReview: mobile });
  expect(confirm).toHaveBeenCalledOnce();
  binding.mockResolvedValue("phone-b");
  await run({ autoReview: mobile });
  await run({ autoReview: { ...mobile, channel: "desktop" } });
  expect(confirm).toHaveBeenCalledTimes(3);
  binding.mockResolvedValueOnce("phone-b").mockResolvedValueOnce("phone-c");
  await expect(run({ autoReview: mobile })).rejects.toMatchObject({
    code: "computer_authorization_expired",
  });
  expect(f.effects).toHaveBeenCalledTimes(4);
  f.sessionGrants.revokeMobileDelegations();
  expect(f.sessionGrants.list()).toMatchObject([{ kind: "review-delegation", label: "审核委托" }]);
});
