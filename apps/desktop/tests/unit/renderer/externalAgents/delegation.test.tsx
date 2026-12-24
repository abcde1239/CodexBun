// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { DelegateDialog } from "@renderer/features/externalAgents/DelegateDialog";
import { ExternalSettingsSection } from "@renderer/features/externalAgents/ExternalSettingsSection";
const request = vi.hoisted(() => ({
  externalAgentSettings: vi.fn(),
  externalAgentTask: vi.fn(),
  getGitWorktreeStatus: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));
test("off by default; delegation preserves task text and previews optional context before explicit confirmation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom does not implement modal dialog methods; browser interaction is checked separately.
  const proto = HTMLDialogElement.prototype;
  const missing = ["showModal", "close"].filter((key) => !(key in proto));
  for (const key of missing)
    Object.defineProperty(proto, key, {
      value(this: HTMLDialogElement) {
        this.open = key === "showModal";
      },
      configurable: true,
    });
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
        <DelegateDialog
          scope={scope}
          profile={profile}
          initial={"审查🔍".repeat(18000) + "excerpt"}
          onClose={close}
        />,
      );
    });
    expect(container.textContent).not.toMatch(/独立审查|添加上下文|任务类型/);
    expect(request.externalAgentTask).not.toHaveBeenCalled();
    await click("预览任务");
    const field = container.querySelector("textarea")!;
    expect(field.readOnly).toBe(true);
    expect(field.hasAttribute("maxlength")).toBe(false);
    expect(field.value).toBe("审查🔍".repeat(18000) + "excerpt");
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
    request.getGitWorktreeStatus.mockResolvedValue({
      entries: [
        { group: "unstaged", path: "a.ts", status: "M" },
        { group: "untracked", path: "ignored", status: "?" },
      ],
    });
    request.externalAgentTask
      .mockResolvedValueOnce({ rows: [], ticket: "diff", preview: "host pointer" })
      .mockResolvedValueOnce({ rows: [], staleReference: true });
    await act(async () =>
      root.render(
        <DelegateDialog
          key="local"
          scope={scope}
          profile={{ ...profile, address: "http://localhost:8765/" }}
          initial="Review"
          onClose={close}
        />,
      ),
    );
    expect(request.getGitWorktreeStatus).not.toHaveBeenCalled();
    await click("添加上下文");
    await click("本机文件");
    expect(document.activeElement).toBe(container.querySelector("input"));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="移除上下文"]')!.click();
    });
    expect(container.querySelector("input")).toBeNull();
    expect(document.activeElement?.textContent).toBe("添加上下文");
    expect(container.querySelector("textarea")!.value).toBe("Review");
    await click("添加上下文");
    await click("Git 差异");
    const select = container.querySelector("select")!;
    expect(select.options).toHaveLength(2);
    await act(async () => {
      select.value = "0";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("预览任务");
    expect(request.externalAgentTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        context: { kind: "git-diff", group: "unstaged", path: "a.ts" },
        text: "Review",
      }),
      expect.anything(),
    );
    expect(container.querySelector("textarea")!.value).toBe("host pointer");
    await click("确认发送");
    expect(close).toHaveBeenCalledTimes(1);
    expect(container.querySelector("textarea")!.value).toBe("Review");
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
      { workspacePath: "project", parentThreadId: "parent", action: "list", detailId: "test" },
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

test("history storage is opt-in per local peer, never offered for remote peers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const local = { id: "local", name: "Local", address: "http://127.0.0.1:4071" };
  const remote = { id: "remote", name: "Remote", address: "https://example.org/" };
  request.externalAgentSettings.mockReset().mockImplementation(async ({ enabled }) => ({
    enabled: true,
    profiles: [{ ...local, retainHistory: enabled }, remote],
  }));
  try {
    await act(async () => root.render(<ExternalSettingsSection />));
    const toggles = container.querySelectorAll<HTMLInputElement>("details [role=switch]");
    expect(toggles).toHaveLength(1);
    expect(toggles[0].checked).toBe(false);
    for (const enabled of [true, false]) {
      await act(async () => toggles[0].click());
      expect(request.externalAgentSettings).toHaveBeenLastCalledWith(
        { action: "retainHistory", id: local.id, enabled },
        expect.anything(),
      );
      expect(toggles[0].checked).toBe(enabled);
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
