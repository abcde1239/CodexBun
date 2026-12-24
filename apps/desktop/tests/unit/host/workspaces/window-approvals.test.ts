import { expect, test, vi } from "vite-plus/test";
import {
  createDesktopToolTurn,
  unavailableDesktopTool,
} from "@host/codex/turns/desktopToolProtocol.ts";
import type { DesktopTools } from "@host/platform/toolContract.ts";
import { desktopManagementForTurn } from "@host/workspace/resources/desktopManagementTools.ts";
import { computerStepReceipts } from "@shared/computer/computerStepOutcome.ts";
import { windowApprovals } from "@host/workspace/turns/windowApprovals.ts";
import type { HostApproval, HostChoice } from "@shared/conversation/hostApproval.ts";

test("window confirmations reject unsupported decisions, invalid labels and late replies", async () => {
  const window = new AbortController(),
    owner = new AbortController();
  const show = vi.fn<(request: HostApproval) => Promise<HostChoice>>().mockResolvedValue("session");
  const close = vi.fn();
  const app = windowApprovals(show, close, window.signal);
  expect(await app.confirmGitUnstage("project", "a.txt", owner.signal)).toBe(false);
  expect(show.mock.calls[0][0].details).toContain("a.txt");
  expect(await app.confirmGitUnstage("project", "a\nb", owner.signal)).toBe(false);
  expect(show).toHaveBeenCalledTimes(1);
  const reply = Promise.withResolvers<HostChoice>();
  show.mockReturnValueOnce(reply.promise);
  const pending = app.confirmDesktopAction({ title: "归档会话", message: "chat" }, owner.signal);
  owner.abort();
  expect(await pending).toBe(false);
  expect(close).toHaveBeenLastCalledWith(show.mock.calls[1][0].id);
  reply.resolve("once");
  show.mockResolvedValueOnce("once");
  expect(await app.confirmBoundedGitMutation("project", "暂存", "a.txt", window.signal)).toBe(true);
  show.mockResolvedValueOnce("once");
  expect(await app.ask("task", "code:\n\tline", window.signal)).toBe("once");
  expect(await app.ask("task", "code:\n\u0000line", window.signal)).toBe("deny");
  window.abort();
  expect(await app.ask("title", "details", new AbortController().signal)).toBe("deny");
});

test.each(["workspace owner revocation", "explicit user denial"] as const)(
  "%s dismisses approval without dispatching or aborting the protocol signal",
  async (decision) => {
    const workspaceOwner = new AbortController();
    const transport = new AbortController();
    const window = new AbortController();
    const shown = Promise.withResolvers<HostApproval>();
    const choice = Promise.withResolvers<HostChoice>();
    const dismiss = vi.fn();
    const { confirmDesktopAction } = windowApprovals(
      (approval) => {
        shown.resolve(approval);
        return choice.promise;
      },
      dismiss,
      window.signal,
    );
    const tool = "archive_project_threads";
    const execute = vi.fn<DesktopTools["call"]>(async () => ({ archived: true }));
    const management = desktopManagementForTurn(
      { specs: [{ name: tool, description: "Archive chats", inputSchema: {} }], call: execute },
      "request-approval",
      () => {},
      workspaceOwner.signal,
      confirmDesktopAction,
    );
    const call = vi.fn<DesktopTools["call"]>(management.call);
    const session = createDesktopToolTurn("owner-thread", new Set([tool]), call);
    session.bind("owner-turn");
    const request = {
      threadId: "owner-thread",
      turnId: "owner-turn",
      callId: "archive-call",
      tool,
      arguments: { workspacePath: "project", threadIds: ["to-archive"] },
    };
    try {
      const result = session.request(request, transport.signal);
      const approval = await shown.promise;
      expect(execute).not.toHaveBeenCalled();
      if (decision === "workspace owner revocation") workspaceOwner.abort("owner revoked");
      else choice.resolve("deny");
      const receipt = await result;
      expect(call.mock.calls[0][1].aborted).toBe(false);
      expect(window.signal.aborted).toBe(false);
      expect(dismiss).toHaveBeenCalledExactlyOnceWith(approval.id);
      expect(execute).not.toHaveBeenCalled();
      if (decision === "workspace owner revocation") {
        choice.resolve("once"); // The dismissed approval cannot be accepted late.
        expect(receipt).toBe(unavailableDesktopTool);
      } else {
        expect(receipt).toEqual({
          success: false,
          contentItems: [{ type: "inputText", text: computerStepReceipts.declined }],
        });
      }
      await expect(session.request(request, transport.signal)).resolves.toBe(receipt);
      expect(call).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      choice.resolve("deny");
      session.close();
    }
  },
);

test("long A2A approvals show the complete payload without relaxing other approvals", async () => {
  const signal = new AbortController().signal;
  const present = vi.fn<(request: HostApproval) => Promise<HostChoice>>().mockResolvedValue("once");
  const approvals = windowApprovals(present, vi.fn(), signal);
  const text = "审查代码\n".repeat(9000) + "tail";
  expect(await approvals.ask("Other", text, signal)).toBe("deny");
  expect(await approvals.askInbound("Peer", text, signal)).toBe("once");
  expect(present).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ details: text, allowSession: false }),
  );
});
