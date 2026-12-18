// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { test, expect, vi } from "vite-plus/test";
import { MobilePairingSettings } from "@renderer/features/settings/components/general/MobilePairingSettings";
import type { MobilePairingState } from "@codexbun/mobile-protocol/pairing";

const request = vi.hoisted(() => ({
  getMobilePairingState: vi.fn(),
  refreshMobilePairingState: vi.fn(),
  createMobilePairingInvite: vi.fn(),
  approveMobilePairing: vi.fn(),
  setMobileDevicePermission: vi.fn(),
  setMobilePairingOrigin: vi.fn(),
  changeMobileQuickTunnel: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));

function deferredState() {
  let resolve!: (state: MobilePairingState) => void;
  const promise = new Promise<MobilePairingState>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("manual refresh overrides an older poll and updates only the controls that need a working tunnel", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
    )!;
  const ready: MobilePairingState = {
    available: true,
    instanceId: "test",
    bound: true,
    enabled: true,
    persistent: true,
    awaitingApproval: true,
    bindingId: "phone",
    permissions: {
      readProjects: true,
      createProject: false,
      createThread: false,
      otherModes: false,
      allowFull: false,
    },
    tunnel: { status: "reachable", checkedAt: Date.now() },
  };
  request.refreshMobilePairingState.mockResolvedValueOnce(ready);
  const poll = deferredState();
  request.getMobilePairingState.mockReturnValue(poll.promise);
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(button("生成二维码").disabled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(request.getMobilePairingState).toHaveBeenCalledTimes(1);
    const refresh = deferredState();
    request.refreshMobilePairingState.mockReturnValueOnce(refresh.promise);
    await act(async () => button("刷新状态").click());
    expect(button("刷新中…").disabled).toBe(true);
    expect(button("生成二维码").disabled).toBe(true);
    await act(async () =>
      refresh.resolve({ ...ready, tunnel: { status: "limited", checkedAt: Date.now() } }),
    );
    await act(async () => poll.resolve(ready));
    expect(container.textContent).toContain("429");
    request.refreshMobilePairingState.mockResolvedValueOnce({
      ...ready,
      tunnel: { status: "cloudflare530", checkedAt: Date.now() },
    });
    await act(async () => button("刷新状态").click());
    expect(container.textContent).toContain("530");
    expect(container.textContent).toContain("隧道连接");
    expect(button("生成二维码").disabled).toBe(true);
    expect(button("撤销配对").disabled).toBe(false);
    const switches = [...container.querySelectorAll<HTMLInputElement>('[role="switch"]')];
    const switchFor = (title: string) =>
      switches.find(
        (control) => control.labels?.[0]?.querySelector("strong")?.textContent === title,
      );
    expect(switchFor("持久配对")?.disabled).toBe(false);
    expect(switchFor("允许手机选择完全访问")?.disabled).toBe(false);
    const code = container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
    expect(code.disabled).toBe(false);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        code,
        "023456",
      );
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("确认配对").disabled).toBe(false);
    request.approveMobilePairing.mockResolvedValueOnce({ approved: true });
    await act(async () => button("确认配对").click());
    expect(request.approveMobilePairing).toHaveBeenCalledExactlyOnceWith({ code: "023456" });
    expect(switchFor("创建项目")?.disabled).toBe(false);
    request.setMobileDevicePermission.mockResolvedValue({
      ...ready,
      permissions: { ...ready.permissions, createProject: true },
    });
    await act(async () => switchFor("创建项目")!.click());
    expect(request.setMobileDevicePermission).toHaveBeenCalledWith({
      bindingId: "phone",
      permission: "createProject",
      enabled: true,
    });
    request.refreshMobilePairingState.mockResolvedValueOnce(ready);
    await act(async () => button("刷新状态").click());
    expect(button("生成二维码").disabled).toBe(false);
    expect(request.createMobilePairingInvite).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("shows binding separately and preserves the edited address through polling and validation", async () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const empty = {
    available: true,
    bound: false,
    enabled: false,
    persistent: true,
    canConfigureOrigin: true,
    instanceId: "fixture",
  };
  const origin = "https://phone.example.test";
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    )!;
  request.refreshMobilePairingState.mockResolvedValue(empty);
  request.getMobilePairingState.mockResolvedValue(empty);
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(container.textContent).toContain("手机未绑定");
    expect(button("生成二维码").disabled).toBe(true);
    expect(container.querySelector('input[type="url"]')).toBeNull();
    await act(async () => button("设置地址").click());
    const input = container.querySelector<HTMLInputElement>('input[type="url"]')!;
    async function edit(value: string) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await edit("http://bad.example.test");
    await act(async () => button("保存地址").click());
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(request.setMobilePairingOrigin).not.toHaveBeenCalled();
    await edit(origin + "/");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(input.value).toBe(origin + "/");
    const probe = deferredState();
    request.refreshMobilePairingState.mockReturnValueOnce(probe.promise);
    request.setMobilePairingOrigin.mockResolvedValue({ ...empty, origin });
    await act(async () => {
      button("保存地址").click();
      button("保存地址").click();
    });
    expect(request.setMobilePairingOrigin).toHaveBeenCalledTimes(1);
    expect(request.setMobilePairingOrigin).toHaveBeenCalledWith({ origin });
    expect(button("生成二维码").disabled).toBe(true);
    await act(async () =>
      probe.resolve({ ...empty, origin, tunnel: { status: "reachable", checkedAt: Date.now() } }),
    );
    expect(button("生成二维码").disabled).toBe(false);
    expect(container.querySelector('input[type="url"]')).toBeNull();
    expect(container.textContent).toContain(origin);
    await act(async () => button("编辑服务地址").click());
    const reopened = container.querySelector<HTMLInputElement>('input[type="url"]')!;
    expect(reopened.value).toBe(origin);
    expect(document.activeElement).toBe(reopened);
    await act(async () => button("取消").click());
    expect(container.querySelector('input[type="url"]')).toBeNull();
    expect(document.activeElement).toBe(button("编辑服务地址"));
    expect(request.setMobilePairingOrigin).toHaveBeenCalledTimes(1);
    request.refreshMobilePairingState.mockResolvedValueOnce({ ...empty, available: false });
    await act(async () => button("刷新状态").click());
    expect(container.textContent).toContain("暂时无法确认");
    expect(container.textContent).not.toContain("手机未绑定");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("a temporary address invites only after the local instance is verified and drops the QR on stop", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const click = (label: string) =>
    act(async () => {
      [...box.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
    });
  const fixed = {
    available: true,
    instanceId: "home",
    origin: "https://phone.example.test",
    canConfigureOrigin: true,
    quickTunnel: { active: false },
    persistent: true,
  };
  const waiting = {
    available: false,
    quickTunnel: { active: true, retryAt: Date.now() + 120000 },
    detail: "HTTP 429",
  };
  const ready = {
    available: true,
    instanceId: "quick",
    origin: "https://fixture.trycloudflare.com",
    quickTunnel: { active: true },
    tunnel: { status: "reachable", checkedAt: Date.now() },
  };
  request.refreshMobilePairingState
    .mockReset()
    .mockResolvedValueOnce(fixed)
    .mockResolvedValueOnce(waiting)
    .mockResolvedValueOnce(ready)
    .mockResolvedValue(fixed);
  request.getMobilePairingState.mockResolvedValue(ready);
  request.changeMobileQuickTunnel.mockResolvedValue({ changed: true });
  request.createMobilePairingInvite
    .mockReset()
    .mockResolvedValue({ svg: "<svg/>", expiresAt: Date.now() + 120000 });
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    await click("启动临时隧道");
    expect(box.textContent).toContain("120 秒");
    expect(request.createMobilePairingInvite).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(request.createMobilePairingInvite).toHaveBeenCalledTimes(1);
    expect(box.querySelector("img")).not.toBeNull();
    expect(box.textContent).not.toContain("持久配对");
    await click("停止隧道");
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toContain(fixed.origin);
    expect(request.changeMobileQuickTunnel.mock.calls).toEqual([
      [{ action: "start" }],
      [{ action: "stop" }],
    ]);
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
