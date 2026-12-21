// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { AgentDiagnosticsSettings } from "@renderer/features/settings/components/general/AgentDiagnosticsSettings";
import type { AgentDiagnosticsRequest, AgentDiagnosticsResponse } from "@shared/desktopRpc";
import type { DiagnosticsStatus } from "@shared/diagnostics";

const agentDiagnostics = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { agentDiagnostics } }),
}));

it("requires consent, defaults to aggregate, and only offers cancellation for its own export", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let status: DiagnosticsStatus = { enabled: false, exporting: false };
  const initialRead = Promise.withResolvers<AgentDiagnosticsResponse>();
  let exportResult = Promise.withResolvers<AgentDiagnosticsResponse>();
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((node) => node.textContent === label);
  function publish(next: DiagnosticsStatus) {
    status = next;
    window.dispatchEvent(new CustomEvent("codexbun-agent-diagnostics", { detail: status }));
  }
  agentDiagnostics.mockImplementation(({ action }: AgentDiagnosticsRequest) => {
    if (action === "read") return initialRead.promise;
    if (action === "enable") publish({ enabled: true, exporting: false });
    if (action === "stop") publish({ enabled: false, exporting: false });
    if (action === "export") {
      publish({ enabled: true, exporting: true });
      return exportResult.promise;
    }
    if (action === "cancelExport") {
      publish({ enabled: true, exporting: false });
      exportResult.resolve({ kind: "export", result: { status: "cancelled" } });
    }
    return { kind: "status", status };
  });
  try {
    await act(async () => root.render(<AgentDiagnosticsSettings />));
    expect(container.querySelector('.loading-skeleton[data-scene="label"]')).not.toBeNull();
    expect(button("同意并开启")).toBeUndefined();
    await act(async () => initialRead.resolve({ kind: "status", status }));
    expect(agentDiagnostics.mock.calls.map(([command]) => command.action)).toEqual(["read"]);
    expect(container.querySelector("select")).toBeNull();
    await act(async () => button("同意并开启")!.click());
    expect(container.querySelector("select")?.value).toBe("aggregate");
    await act(async () => publish({ enabled: true, exporting: true }));
    expect(button("导出中")?.disabled).toBe(true);
    expect(button("取消导出")).toBeUndefined();
    await act(async () => publish({ enabled: true, exporting: false }));
    await act(async () => button("选择文件夹并导出")!.click());
    expect(agentDiagnostics).toHaveBeenLastCalledWith(
      { action: "export", includeDetails: false },
      { maxRequestTime: Infinity },
    );
    expect(button("取消导出")?.getAttribute("aria-label")).toBe("取消诊断导出");
    expect(button("取消导出")?.querySelector(".about-diagnostics-spinner")).not.toBeNull();
    expect(container.querySelector("select")?.disabled).toBe(true);
    await act(async () => button("取消导出")!.click());
    expect(document.querySelector(".app-notification")?.textContent).toContain("已取消导出。");
    exportResult = Promise.withResolvers<AgentDiagnosticsResponse>();
    await act(async () => {
      const select = container.querySelector("select")!;
      select.value = "details";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("选择文件夹并导出")!.click());
    expect(agentDiagnostics).toHaveBeenLastCalledWith(
      { action: "export", includeDetails: true },
      { maxRequestTime: Infinity },
    );
    await act(async () => {
      publish({ enabled: true, exporting: false });
      exportResult.resolve({ kind: "export", result: { status: "exported" } });
    });
    expect(container.querySelector("select")?.value).toBe("aggregate");
    await act(async () => button("停止并清空")!.click());
    expect(container.querySelector("select")).toBeNull();
    expect(button("同意并开启")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
