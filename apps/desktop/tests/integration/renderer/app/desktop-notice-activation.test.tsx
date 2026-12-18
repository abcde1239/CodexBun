// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { useDesktopNoticeActivation } from "@renderer/features/app/hooks/useDesktopNoticeActivation";
import type { DesktopNotice } from "@shared/app/notifications";
const take = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { takeDesktopNoticeActivation: take } }),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
test("cold-start activation waits for the catalog and retains a late receipt while navigation is locked", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.body.appendChild(document.createElement("div")),
    root = createRoot(element),
    open = vi.fn(),
    openLocal = vi.fn().mockResolvedValue(true);
  const receipt = Promise.withResolvers<DesktopNotice | null>();
  const newChat = vi.fn();
  const petSettings = vi.fn();
  take.mockReturnValueOnce(receipt.promise).mockResolvedValue(null);
  function Probe({ ready, busy }: { ready: boolean; busy: boolean }) {
    useDesktopNoticeActivation(
      {
        desktop: true,
        loading: false,
        projectsLoaded: ready,
        busy,
        projectNavigationLock: "",
        workspace: { path: "project", name: "fixture" },
        navigation: ready ? { activeThreadId: "old", threads: [] } : null,
        onOpenProject: open,
        openLocalThread: openLocal,
      },
      { newChat, petSettings, ready: () => !busy },
    );
    return null;
  }
  const render = (ready: boolean, busy: boolean) =>
    act(async () => root.render(<Probe ready={ready} busy={busy} />));
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  try {
    await render(false, false);
    await tick();
    expect(take).not.toHaveBeenCalled();
    await render(true, false);
    await tick();
    expect(take).toHaveBeenCalledOnce();
    await render(true, true);
    await act(async () =>
      receipt.resolve({
        id: "notice",
        workspacePath: "project",
        threadId: "target",
        title: "completed",
        createdAt: Date.now(),
      }),
    );
    expect(open).not.toHaveBeenCalled();
    await render(true, false);
    await tick();
    expect(open).toHaveBeenCalledExactlyOnceWith("project", "target");
    await tick();
    expect(open).toHaveBeenCalledOnce();
    take.mockResolvedValueOnce({
      workspacePath: "local-chat:fixture",
      threadId: "local",
      local: true,
    });
    await tick();
    expect(openLocal).toHaveBeenCalledExactlyOnceWith("local");
    expect(open).toHaveBeenCalledOnce();
    take.mockResolvedValueOnce({ command: "pet-settings" });
    await tick();
    expect(petSettings).toHaveBeenCalledOnce();
    take.mockResolvedValueOnce({ command: "new-chat" });
    await tick();
    expect(newChat).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
