import { expect, test, vi } from "vite-plus/test";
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
