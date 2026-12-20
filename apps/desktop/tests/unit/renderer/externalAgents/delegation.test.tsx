// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { DelegateDialog } from "@renderer/features/externalAgents/DelegateDialog";
import { ExternalSettingsSection } from "@renderer/features/externalAgents/ExternalSettingsSection";
const request = vi.hoisted(() => ({
  externalAgentSettings: vi.fn(),
  externalAgentTask: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));
test("off by default; independent review previews the exact outbound text before explicit confirmation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom does not implement modal dialog methods; browser interaction is checked separately.
  const proto = HTMLDialogElement.prototype;
  const missing = ["showModal", "close"].filter((key) => !(key in proto));
  for (const key of missing)
    Object.defineProperty(proto, key, { value: vi.fn(), configurable: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const scope = { workspacePath: "project", parentThreadId: "parent" };
  const profile = {
    name: "Peer",
    address: "https://example.org/",
    id: "p",
    streaming: true,
    protocol: "1.0" as const,
  };
  const close = vi.fn();
  request.externalAgentSettings.mockResolvedValue({ enabled: false, profiles: [profile] });
  request.externalAgentTask
    .mockResolvedValueOnce({ rows: [], ticket: "single-use" })
    .mockResolvedValueOnce({ rows: [] });
  const click = async (label: string) =>
    act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === label)!
        .click();
    });
  try {
    await act(async () => root.render(<ExternalSettingsSection />));
    expect(container.querySelector<HTMLInputElement>("[role=switch]")?.checked).toBe(false);
    expect(container.textContent).not.toContain("Peer");
    await act(async () => {
      root.render(
        <DelegateDialog scope={scope} profile={profile} initial="excerpt" onClose={close} />,
      );
    });
    await click("独立审查");
    expect(request.externalAgentTask).not.toHaveBeenCalled();
    await click("预览任务");
    const field = container.querySelector("textarea")!;
    expect(field.readOnly).toBe(true);
    expect(field.value).toContain("excerpt");
    expect(request.externalAgentTask).toHaveBeenCalledExactlyOnceWith(
      { ...scope, action: "prepare", profileId: "p", text: field.value, previousId: undefined },
      expect.anything(),
    );
    await click("确认发送");
    expect(request.externalAgentTask).toHaveBeenCalledTimes(2);
    expect(request.externalAgentTask).toHaveBeenLastCalledWith(
      { ...scope, action: "confirm", ticket: "single-use" },
      expect.anything(),
    );
    expect(close).toHaveBeenCalledWith(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    for (const key of missing) Reflect.deleteProperty(proto, key);
    vi.unstubAllGlobals();
  }
});

test("a settings failure ends detail loading and focus retries without sending a task", async () => {
  const { ExternalTaskPanel } =
    await import("@renderer/features/sidechat/components/ExternalTaskPanel");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  request.externalAgentSettings
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ enabled: true, profiles: [] });
  request.externalAgentTask.mockReset().mockResolvedValue({ rows: [] });
  try {
    await act(async () =>
      root.render(
        <ExternalTaskPanel
          active
          task={{
            scope: { workspacePath: "project", parentThreadId: "parent" },
            delegationId: "test",
            name: "Peer",
          }}
        />,
      ),
    );
    expect(container.textContent).toContain("无法读取 A2A 任务");
    expect(request.externalAgentTask).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(container.textContent).toContain("已无该 A2A 任务记录");
    expect(request.externalAgentTask).toHaveBeenCalledExactlyOnceWith(
      { workspacePath: "project", parentThreadId: "parent", action: "list" },
      expect.anything(),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("focus after disabling delegation cannot reuse a stale in-flight settings read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const old = Promise.withResolvers<{ enabled: boolean; profiles: [] }>();
  request.externalAgentSettings
    .mockReset()
    .mockResolvedValueOnce({ enabled: true, profiles: [] })
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue({ enabled: false, profiles: [] });
  try {
    await act(async () => root.render(<ExternalSettingsSection />));
    const toggle = container.querySelector<HTMLInputElement>("[role=switch]")!;
    expect(toggle.checked).toBe(true);
    const focus = () =>
      act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
    await focus();
    await act(async () => toggle.click());
    expect(toggle.checked).toBe(false);
    await focus();
    await act(async () => old.resolve({ enabled: true, profiles: [] }));
    expect(toggle.checked).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
