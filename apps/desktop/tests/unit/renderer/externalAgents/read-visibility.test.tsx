// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { AgentReply, AgentRow, ExternalAction } from "@shared/conversation/externalAgents";
import { useExternalRows } from "@renderer/features/externalAgents/ExternalChildren";
import { changed } from "@renderer/services/conversations/externalAgents";

const request = vi.hoisted(() => ({
  externalAgentSettings: vi.fn(),
  externalAgentTask: vi.fn<(req: ExternalAction) => Promise<AgentReply>>(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));

const scope = { workspacePath: "project", parentThreadId: "parent" };
const pending: AgentRow = {
  delegationId: "task",
  profileId: "peer",
  name: "Agent",
  state: "running",
  canCheck: false,
  canContinue: false,
  cancelRequested: false,
};

afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each([undefined, "task"])(
  "parking projection %s stops polling without rereading, while notices and reopening still refresh",
  async (detailId) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    request.externalAgentSettings.mockResolvedValue({ enabled: true, profiles: [] });
    request.externalAgentTask.mockResolvedValue({ rows: [pending] });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    function Probe({ visible, parentThreadId }: { visible: boolean; parentThreadId: string }) {
      const result = useExternalRows(scope.workspacePath, parentThreadId, true, visible, detailId);
      return <output>{(detailId ? result.detail : result.rows[0])?.state ?? result.phase}</output>;
    }
    const render = (visible: boolean, parentThreadId = scope.parentThreadId) =>
      act(async () => root.render(<Probe visible={visible} parentThreadId={parentThreadId} />));
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    try {
      await render(true);
      expect(request.externalAgentTask).toHaveBeenCalledTimes(1);
      await advance(1500);
      expect(request.externalAgentTask).toHaveBeenCalledTimes(2);
      await render(false);
      await advance(3000);
      expect(request.externalAgentTask).toHaveBeenCalledTimes(2);

      const late = Promise.withResolvers<AgentReply>();
      request.externalAgentTask.mockReturnValueOnce(late.promise);
      await render(true);
      expect(request.externalAgentTask).toHaveBeenCalledTimes(3);
      await render(false);
      await act(async () => {
        late.resolve({ rows: [pending] });
      });
      await advance(3000);
      expect(request.externalAgentTask).toHaveBeenCalledTimes(3);

      request.externalAgentTask.mockResolvedValue({ rows: [{ ...pending, state: "completed" }] });
      await act(async () => {
        window.dispatchEvent(new CustomEvent(changed, { detail: scope }));
      });
      expect(container.textContent).toBe("completed");
      expect(request.externalAgentTask).toHaveBeenCalledTimes(4);

      await render(true);
      expect(request.externalAgentTask).toHaveBeenCalledTimes(5);
      await render(false);
      await render(true, "another-parent");
      expect(request.externalAgentTask).toHaveBeenCalledTimes(6);
      expect(request.externalAgentTask.mock.lastCall?.[0]).toEqual({
        ...scope,
        parentThreadId: "another-parent",
        action: "list",
        detailId,
      });
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);
