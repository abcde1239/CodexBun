import { expect, it } from "vite-plus/test";
import { observeShare } from "../../../../src/host/app/mobile/mobilePublisher.ts";
import type { Snapshot } from "@codexbun/mobile-protocol";
it.each(["completed", "interrupted", "failed", "unknown"] as const)(
  "shares one scoped turn through %s without forwarding private fields",
  (end) => {
    const published: Snapshot[] = [];
    const target = process.cwd();
    const observe = observeShare(target, "PC", "check", (s) => published.push(s));
    const send = (
      event: Parameters<typeof observe>[0]["event"],
      workspacePath = target,
      requestId = "private-request",
    ) => observe({ workspacePath, requestId, event });
    const turn = { threadId: "private-thread", turnId: "private-turn" };
    const start = { type: "turn" as const, ...turn };
    const approval = { ...turn, itemId: "private-item", reason: "private-reason", changes: [] };
    send(start, target + "-other");
    expect(published).toHaveLength(0);
    send(start);
    send({ type: "fileApprovalRequested", ...approval, approvalKey: "a" });
    send({ type: "fileApprovalRequested", ...approval, approvalKey: "b" });
    send({ type: "fileApprovalClosed", ...approval, approvalKey: "a" });
    send({ type: "fileApprovalClosed", ...approval, approvalKey: "b" });
    send({ type: "completed", ...turn, turnId: "other" });
    send({ type: "error", message: "private" }, target, "other");
    if (end === "failed" || end === "unknown")
      send({
        type: "error",
        message: "private",
        ...(end === "failed" ? { confirmedFailure: true } : {}),
      });
    else send({ type: end, ...turn });
    send(start, target, "next");
    expect(published.map((s) => s.state)).toEqual(["running", "awaitingApproval", "running", end]);
    expect(published.map((s) => s.revision)).toEqual([1, 2, 3, 4]);
    expect(JSON.stringify(published)).not.toContain("private");
  },
);
