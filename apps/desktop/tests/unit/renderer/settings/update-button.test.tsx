// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { UpdateButton } from "@renderer/features/app/components/UpdateButton";
import { publishCliUpdate } from "@renderer/services/platform/cliUpdateNotice";
const read = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { appUpdate: read } }),
}));

test("the corner only reads status and routes independent app and managed engine updates", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const open = vi.fn();
  const refresh = async (phase: string) =>
    act(async () => {
      read.mockResolvedValue({ phase, version: "1.2.3", progress: 45 });
      window.dispatchEvent(new Event("codexbun-app-update"));
      window.dispatchEvent(new Event("codexbun-app-update"));
      await vi.advanceTimersByTimeAsync(210);
    });
  try {
    read.mockResolvedValue({ phase: "idle" });
    await act(async () => root.render(<UpdateButton onOpen={open} />));
    expect(host.childElementCount).toBe(0);
    for (const phase of ["checking", "error", "disabled"]) {
      await refresh(phase);
      expect(host.childElementCount).toBe(0);
    }
    await refresh("available");
    expect(host.textContent).toContain("可下载 1.2.3");
    await refresh("downloading");
    expect(host.textContent).toContain("45%");
    await refresh("ready");
    expect(host.textContent).toContain("重启并更新");
    await act(async () => publishCliUpdate({ phase: "updating", version: "0.2.0" }));
    expect(host.textContent).toContain("正在更新至 0.2.0");
    const trigger = host.querySelector<HTMLButtonElement>(".workbench-update")!;
    const panel = host.querySelector<HTMLElement>("[popover]")!;
    const rect = vi
      .spyOn(trigger, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(18, 640, 26, 26));
    await act(async () => {
      panel.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
    });
    expect(panel.style.top).toBe("auto");
    rect.mockReturnValue(new DOMRect(12, 18, 26, 26));
    window.dispatchEvent(new Event("resize"));
    expect(panel.style.top).toBe("52px");
    expect(panel.style.left).toBe("12px");
    const rows = host.querySelectorAll<HTMLButtonElement>("[popover] button");
    expect(rows).toHaveLength(2);
    await act(async () => rows[0].click());
    expect(open).toHaveBeenLastCalledWith("about");
    await act(async () => rows[1].click());
    expect(open).toHaveBeenLastCalledWith("configuration");
    await act(async () => publishCliUpdate(null));
    expect(host.textContent).not.toContain("托管 CLI");
    expect(host.textContent).toContain("CodexBun");
    await refresh("latest");
    expect(host.childElementCount).toBe(0);
    expect(read.mock.calls).toEqual(Array(8).fill([{ action: "read" }]));
    await act(async () => {
      read.mockResolvedValue({
        phase: "latest",
        driver: { installed: "0.73.7", target: "0.84.0" },
      });
      window.dispatchEvent(new Event("codexbun-app-update"));
      await vi.advanceTimersByTimeAsync(210);
    });
    expect(host.textContent).toContain("cua-driver");
    await act(async () => host.querySelector<HTMLButtonElement>("[popover] button")!.click());
    expect(open).toHaveBeenLastCalledWith("about");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    publishCliUpdate(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
