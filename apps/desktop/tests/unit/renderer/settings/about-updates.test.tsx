// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { AboutSettings } from "@renderer/features/settings/components/general/AboutSettings";
import type { UpdateState } from "@shared/app/appUpdates";
const request = vi.hoisted(() => ({ appUpdate: vi.fn(), openExternalHttpsLink: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));
test("About consumes host state without initiating a network check on mount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let state: UpdateState = { phase: "idle", mode: "notify" };
  request.appUpdate.mockImplementation(() => ({ ...state }));
  try {
    await act(async () => root.render(<AboutSettings />));
    expect(request.appUpdate).toHaveBeenCalledWith({ action: "read" });
    expect(host.textContent).not.toContain("构建模式");
    const button = host.querySelector("button")!;
    state = { mode: "notify", phase: "checking" };
    await act(async () => button.click());
    expect(request.appUpdate).toHaveBeenLastCalledWith({ action: "check" });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.querySelector(".about-update-spinner")).not.toBeNull();
    state = { mode: "notify", phase: "available", version: "0.0.9" };
    await act(async () => {
      window.dispatchEvent(new Event("codexbun-app-update"));
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("下载更新");
    state = { ...state, phase: "downloading", progress: 36 };
    await act(async () => button.click());
    expect(host.querySelector("progress")?.value).toBe(36);
    expect(button.textContent).toBe("取消下载");
    await act(async () => button.click());
    expect(request.appUpdate).toHaveBeenLastCalledWith({ action: "cancel" });
    state = { ...state, phase: "ready" };
    await act(async () => {
      window.dispatchEvent(new Event("codexbun-app-update"));
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(button.textContent).toBe("重启并更新");
    await act(async () => button.click());
    expect(request.appUpdate).toHaveBeenLastCalledWith({ action: "install" });
    const reveal = [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "显示安装包",
    )!;
    await act(async () => reveal.click());
    expect(request.appUpdate).toHaveBeenLastCalledWith({ action: "reveal" });
    request.appUpdate.mockRejectedValueOnce(Error());
    await act(async () => button.click());
    expect(host.textContent).not.toContain("已是最新版本");
    expect(button.textContent).toBe("重试");
    state = { phase: "latest", mode: "notify", driver: { installed: "0.73.7", target: "0.84.0" } };
    await act(async () => button.click());
    const driver = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("0.84.0"),
    )!;
    expect(host.textContent).toContain("0.73.7");
    state.driver = { ...state.driver!, updating: true };
    await act(async () => driver.click());
    expect(request.appUpdate).toHaveBeenLastCalledWith({
      action: "updateDriver",
      target: "0.84.0",
    });
    expect(driver.disabled).toBe(true);
    expect(button.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
