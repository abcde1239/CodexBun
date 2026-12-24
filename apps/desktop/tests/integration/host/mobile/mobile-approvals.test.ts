import { expect, test, vi } from "vite-plus/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computerApprovalWireVersion,
  legacyComputerApprovalWireVersion,
  type ComputerApprovalAnswer,
  type ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import type { CommandApprovalEvent } from "@shared/conversation/conversation.ts";
import { createComputerApprovalReceipts } from "@host/codex/turns/computerApprovalReceipts.ts";
import { createCommandApprovals } from "@host/codex/turns/commandApprovals.ts";
import { MobileTranscript } from "@host/app/mobile/transcript.ts";
import { mobileApprovals } from "@host/app/mobile/approvals.ts";

test("phone and local plugin prompt share one decision, with abort and route isolation", async () => {
  const inbox = mobileApprovals({});
  const owner = new AbortController();
  let native: AbortSignal | undefined;
  const result = inbox.reviewPlugin("project", "chat", "plugin tool", owner.signal, (signal) => {
    native = signal;
    return new Promise(() => {});
  });
  const [row] = inbox.list("project", "chat");
  expect(inbox.list("project", "other")).toEqual([]);
  expect(() => inbox.decide("other", "chat", row.id, "accept")).toThrow();
  inbox.decide("project", "chat", row.id, "accept");
  expect(await result).toBe("once");
  expect(native?.aborted).toBe(true);
  expect(() => inbox.decide("project", "chat", row.id, "accept")).toThrow();
  const cancelled = inbox.reviewPlugin("project", "chat", "second", owner.signal);
  owner.abort();
  expect(await cancelled).toBe("deny");
  expect(inbox.list("project", "chat")).toEqual([]);
});

test("mobile command approval resolves the original request exactly once", () => {
  const decideCommandApproval = vi.fn();
  const inbox = mobileApprovals({ decideCommandApproval });
  const ref = { threadId: "chat", turnId: "turn", itemId: "tool", approvalKey: "approval" };
  const route = { workspacePath: "project", requestId: "request" };
  inbox.observe({
    ...route,
    event: {
      ...ref,
      type: "commandApprovalRequested",
      command: 'git status --short -- "folder with spaces"',
      cwd: "project",
      reason: "Review the working tree",
      hasRuleSuggestion: true,
      allowSession: true,
      similarCommandPrefix: ["git", "status"],
    },
  });
  const [row] = inbox.list("project", "chat");
  expect(row.commandReview).toEqual({
    command: 'git status --short -- "folder with spaces"',
    cwd: "project",
    reason: "Review the working tree",
  });
  expect(row.details).toBe(
    'Review the working tree\n\nproject\n\ngit status --short -- "folder with spaces"',
  );
  expect(row.similarCommandPrefix).toEqual(["git", "status"]);
  expect(row.allowSession).toBeUndefined();
  expect(inbox.list("elsewhere", "chat")).toEqual([]);
  expect(inbox.list("project", "other")).toEqual([]);
  expect(() => inbox.decide("project", "other", row.id, "accept")).toThrow();
  expect(() => inbox.decide("project", "chat", "approval", "acceptForSession")).toThrow();
  inbox.decide("project", "chat", "approval", "allowSimilar");
  expect(decideCommandApproval).toHaveBeenCalledWith({
    ...ref,
    ...route,
    decision: "allowSimilar",
  });
  expect(() => inbox.decide("project", "chat", "approval", "accept")).toThrow();
});

test.each(["git status\u202e", "git\u001b status", "x".repeat(481)])(
  "never sends ambiguous or oversized command text in either review format",
  (command) => {
    const decideCommandApproval = vi.fn();
    const inbox = mobileApprovals({ decideCommandApproval });
    inbox.observe({
      workspacePath: "project",
      requestId: "request",
      event: {
        type: "commandApprovalRequested",
        threadId: "chat",
        turnId: "turn",
        itemId: "tool",
        approvalKey: "approval",
        command,
        cwd: "project",
        reason: "synthetic private reason",
        hasRuleSuggestion: true,
        similarCommandPrefix: ["git"],
      },
    });
    expect(inbox.list("project", "chat", computerApprovalWireVersion)).toEqual([
      {
        id: "approval",
        kind: "command",
        title: "执行命令",
        details: "此请求无法在手机上完整显示，请在电脑上审阅。",
        desktopOnly: true,
      },
    ]);
    expect(() => inbox.decide("project", "chat", "approval", "accept")).toThrow();
    expect(decideCommandApproval).not.toHaveBeenCalled();
  },
);

test("a change too large to preview in full can only be declined on the phone", () => {
  const decideFileApproval = vi.fn();
  const inbox = mobileApprovals({ decideFileApproval });
  inbox.observe({
    workspacePath: "p",
    requestId: "r",
    event: {
      type: "fileApprovalRequested",
      threadId: "c",
      turnId: "t",
      itemId: "i",
      approvalKey: "a",
      reason: null,
      changes: [{ operation: "add", path: "large", diff: "x".repeat(64001) }],
    },
  });
  expect(inbox.list("p", "c")[0].desktopOnly).toBe(true);
  expect(() => inbox.decide("p", "c", "a", "accept")).toThrow();
  inbox.decide("p", "c", "a", "decline");
  expect(decideFileApproval).toHaveBeenCalledOnce();
});

test.each(["desktop", "phone"] as const)(
  "scoped computer approval is consumed by the first valid %s answer",
  async (winner) => {
    const directory = mkdtempSync(join(tmpdir(), "codexbun-computer-approval-"));
    const workspacePath = process.cwd();
    const requestId = "computer-request";
    const threadId = "chat";
    const turnId = "engine-turn";
    const itemId = "computer-action";
    const path = join(directory, "receipts.sqlite");
    const history = createComputerApprovalReceipts(path);
    const decisions = vi.fn();
    const transcript = new MobileTranscript(threadId, turnId);
    const events: CommandApprovalEvent[] = [];
    const desktop = createCommandApprovals(workspacePath, undefined, (event) => {
      if (event.type === "commandApprovalClosed") history.remember(workspacePath, event);
      inbox.observe({ workspacePath, requestId, event });
      transcript.observe(event);
      events.push(event);
    });
    const inbox = mobileApprovals({ decideCommandApproval: (answer) => desktop.decide(answer) });
    const controller = new AbortController();
    const request: ComputerApprovalRequest = {
      version: 1,

      target: "项目群",
      recipient: "GPT 模型",
      capabilities: ["screenshot", "page"],
      scopes: ["once", "task", "session"],
    };
    const answer: ComputerApprovalAnswer = {
      version: 1,
      scope: "task",
    };
    try {
      desktop.bind(turnId);
      desktop.request(
        { params: { threadId, turnId, itemId } },
        () => {},
        controller.signal,
        threadId,
        {
          command: "sensitive operation detail",
          reason: "继续查看",
          computerApproval: { request, accept: decisions },
        },
      );
      await vi.waitFor(() => expect(events).toHaveLength(1));
      const [legacy] = inbox.list(workspacePath, threadId);
      expect(legacy).toMatchObject({ desktopOnly: true });
      expect(legacy.computerApproval).toBeUndefined();
      expect(legacy.details).not.toContain("sensitive operation detail");
      const [v2] = inbox.list(workspacePath, threadId, legacyComputerApprovalWireVersion);
      expect(v2).toMatchObject({ computerApproval: { ...request, scopes: ["once", "task"] } });
      expect(() =>
        inbox.decide(
          workspacePath,
          threadId,
          v2.id,
          { ...answer, scope: "session" },
          legacyComputerApprovalWireVersion,
        ),
      ).toThrow("rejected");
      const [modern] = inbox.list(workspacePath, threadId, computerApprovalWireVersion);
      expect(modern).toMatchObject({ computerApproval: request });
      const ref = { workspacePath, requestId, threadId, turnId, itemId, approvalKey: modern.id };
      expect(() => inbox.decide(workspacePath, threadId, modern.id, "acceptForSession")).toThrow();
      expect(() => inbox.decide(workspacePath, threadId, modern.id, "accept")).toThrow();
      expect(() =>
        inbox.decide(workspacePath, threadId, modern.id, "accept", computerApprovalWireVersion),
      ).toThrow();
      expect(() => desktop.decide({ ...ref, decision: "accept" })).toThrow();
      expect(() => inbox.decide(workspacePath, threadId, modern.id, answer)).toThrow();
      const obsolete = {
        ...answer,
        amounts: { screenshot: 4, page: 2 },
      } as unknown as ComputerApprovalAnswer;
      expect(() =>
        inbox.decide(workspacePath, threadId, modern.id, obsolete, computerApprovalWireVersion),
      ).toThrow();
      expect(() =>
        desktop.decide({ ...ref, decision: "accept", computerApproval: obsolete }),
      ).toThrow();
      expect(() =>
        desktop.decide({
          ...ref,
          decision: "accept",
          computerApproval: { ...answer, scope: "chat" },
        }),
      ).toThrow();
      const onPhone = () =>
        inbox.decide(workspacePath, threadId, modern.id, answer, computerApprovalWireVersion);
      const onDesktop = () =>
        desktop.decide({ ...ref, decision: "accept", computerApproval: answer });
      if (winner === "phone") {
        expect(onPhone()).toEqual({ answered: true });
        expect(onDesktop).toThrow();
      } else {
        onDesktop();
        expect(onPhone).toThrow();
      }
      await vi.waitFor(() => expect(decisions).toHaveBeenCalledExactlyOnceWith(answer));
      expect(inbox.list(workspacePath, threadId, computerApprovalWireVersion)).toEqual([]);
      expect(events[1]).toMatchObject({
        computerApprovalReceipt: {
          decision: "approved",
          ...answer,
        },
      });
      const receiptText = transcript.lines("stream")[0]?.text;
      expect(receiptText).toBe(
        "电脑审批 · 已批准（本次任务） · 目标：项目群 · 能力：截取画面并发送给模型、在已核验区域翻页 · 接收方：GPT 模型",
      );
      expect(history.read("elsewhere", threadId, new Set([turnId]))).toEqual([]);
      expect(history.read(workspacePath, threadId, new Set(["other-turn"]))).toEqual([]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const restored = createComputerApprovalReceipts(path).read(
        workspacePath,
        threadId,
        new Set([turnId]),
      );
      expect(restored).toEqual([events[1]]);
      expect(JSON.stringify(restored)).not.toContain("sensitive operation detail");
    } finally {
      controller.abort();
      desktop.close();
      await new Promise<void>((resolve) => setImmediate(resolve));
      rmSync(directory, { force: true, recursive: true });
    }
  },
);

test("mobile computer reviewer delegation belongs to one live project and chat", async () => {
  const bridge = new AbortController();
  const inbox = mobileApprovals({}, bridge.signal);
  const turn = new AbortController();
  const ready = inbox.confirmComputerReview(
    "project",
    "phone",
    "Delegate review?",
    "Review model",
    turn.signal,
    () => true,
  );
  const [row] = inbox.list("project", "phone");
  expect(row).toMatchObject({ title: "Delegate review?", details: "Review model" });
  expect(inbox.list("project", "desktop-active-chat")).toEqual([]);
  expect(() => inbox.decide("other-project", "phone", row.id, "accept")).toThrow();
  expect(() => inbox.decide("project", "phone", row.id, "acceptForSession")).toThrow();
  inbox.decide("project", "phone", row.id, "accept");
  expect(await ready).toBe(true);
  expect(() => inbox.decide("project", "phone", row.id, "accept")).toThrow();
  const waiting = inbox.confirmComputerReview(
    "project",
    "phone",
    "Delegate review?",
    "Review model",
    turn.signal,
    () => true,
  );
  bridge.abort();
  expect(await waiting).toBe(false);
  expect(inbox.list("project", "phone")).toEqual([]);
});

test("mobile file counts come from operations, never paths or patch text", () => {
  const inbox = mobileApprovals({ decideFileApproval: vi.fn() });
  inbox.observe({
    workspacePath: "p",
    requestId: "r",
    event: {
      type: "fileApprovalRequested",
      threadId: "c",
      turnId: "t",
      itemId: "i",
      approvalKey: "a",
      reason: null,
      changes: [
        { operation: "add", path: "删除 fake", diff: "删除 fake" },
        { operation: "update", path: "old", movePath: "new", diff: "" },
        { operation: "delete", path: "gone", diff: "" },
      ],
    },
  });
  expect(inbox.list("p", "c")[0]).toMatchObject({
    fileOperations: { add: 1, update: 0, move: 1, delete: 1 },
    details: expect.stringContaining("old → new"),
  });
});
