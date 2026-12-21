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
  setMobilePairingPersistent: vi.fn(),
  setMobilePairingOrigin: vi.fn(),
  changeMobileQuickTunnel: vi.fn(),
  changeMobileLan: vi.fn(),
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

function channel(container: ParentNode, label: string) {
  return container.querySelector<HTMLInputElement>(`input[type="radio"][aria-label="${label}"]`)!;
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
  request.getMobilePairingState.mockReturnValueOnce(poll.promise).mockResolvedValue(ready);
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(button("生成二维码").disabled).toBe(true);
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
    const management = container.querySelector<HTMLDetailsElement>(".settings-mobile-management")!;
    expect(management.open).toBe(false);
    management.querySelector("summary")!.click();
    expect(management.open).toBe(true);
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
    expect(button("生成二维码").disabled).toBe(true);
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
    quickTunnel: { active: false },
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
    await act(async () => channel(container, "临时公网连接").click());
    expect(container.querySelector('input[type="url"]')).toBeNull();
    expect(button("启动临时隧道").disabled).toBe(true);
    await act(async () => channel(container, "自定义连接").click());
    expect(container.querySelector<HTMLInputElement>('input[type="url"]')?.value).toBe(
      origin + "/",
    );
    expect(request.changeMobileQuickTunnel).not.toHaveBeenCalled();
    expect(request.setMobilePairingOrigin).not.toHaveBeenCalled();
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
    await act(async () => channel(box, "临时公网连接").click());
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

test("custom HTTPS comes first, copies the loopback upstream, and explains a WebSocket-only failure", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clipboard = vi.fn().mockResolvedValue(undefined);
  const clipboardSpy = vi
    .spyOn(window, "navigator", "get")
    .mockReturnValue(Object.create(navigator, { clipboard: { value: { writeText: clipboard } } }));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (el) => (el.getAttribute("aria-label") ?? el.textContent) === label,
    )!;
  const localOrigin = "http://127.0.0.1:34567";
  const oldOrigin = "https://desktop.tailnet.example.test";
  const old = {
    available: true,
    bound: true,
    enabled: true,
    persistent: true,
    canConfigureOrigin: true,
    origin: oldOrigin,
    localOrigin,
    instanceId: "own-instance",
    quickTunnel: { active: false },
    tunnel: { status: "websocketUnavailable", checkedAt: Date.now() },
  };
  request.refreshMobilePairingState.mockReset().mockResolvedValue(old);
  request.getMobilePairingState.mockReset().mockResolvedValue(old);
  request.setMobilePairingOrigin.mockReset();
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(container.textContent).not.toContain("手机只需能访问该 HTTPS 地址，不需要公网入口。");
    expect(channel(container, "自定义连接").checked).toBe(true);
    expect(button("启动临时隧道")).toBeUndefined();
    const guide = container.querySelector("details")!;
    expect(guide.open).toBe(false);
    expect(guide.textContent).toContain(localOrigin);
    guide.querySelector("summary")!.click();
    expect(guide.open).toBe(true);
    expect(guide.querySelector("ul")).toBeNull();
    expect(guide.textContent).toContain("HTTPS 和 WSS");
    expect(guide.textContent).toContain("请勿转发管理端口");
    expect(container.textContent).toContain("请检查反代的 WebSocket 转发设置");
    expect(button("生成二维码").disabled).toBe(true);
    expect(button("撤销配对").disabled).toBe(false);
    await act(async () => button("复制监听地址").click());
    expect(clipboard).toHaveBeenCalledExactlyOnceWith(localOrigin);
    expect(container.textContent).toContain("已复制监听地址");
    await act(async () => button("编辑服务地址").click());
    expect(container.textContent).toContain("现有手机绑定失效");
    const input = container.querySelector<HTMLInputElement>('input[type="url"]')!;
    const edit = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const origin = "https://desktop.lan.example.test:8443";
    await edit(origin);
    const ready = {
      ...old,
      origin,
      bound: false,
      enabled: false,
      tunnel: { status: "reachable", checkedAt: Date.now() },
    };
    request.setMobilePairingOrigin.mockResolvedValueOnce({ ...ready, tunnel: undefined });
    request.refreshMobilePairingState.mockResolvedValueOnce(ready);
    await act(async () => button("保存地址").click());
    expect(request.setMobilePairingOrigin).toHaveBeenCalledExactlyOnceWith({ origin });
    expect(container.textContent).toContain("原手机绑定已失效，请重新扫码配对");
    expect(button("生成二维码").disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    clipboardSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("old separately managed pairing service can generate QR without a guessed loopback target", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const legacy = {
    available: true,
    bound: false,
    enabled: false,
    persistent: true,
    origin: "https://legacy.example.test",
  };
  request.refreshMobilePairingState.mockReset().mockResolvedValue(legacy);
  request.getMobilePairingState.mockReset().mockResolvedValue(legacy);
  request.createMobilePairingInvite
    .mockReset()
    .mockResolvedValue({ svg: "<svg/>", expiresAt: Date.now() + 120000 });
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(container.textContent).toContain("当前配对服务版本不支持入口检测");
    expect(container.querySelector('[aria-label="复制监听地址"]')).toBeNull();
    expect(container.querySelector('[aria-label="编辑服务地址"]')).toBeNull();
    expect(container.textContent).not.toContain("Cloudflare");
    const qr = [...container.querySelectorAll("button")].find(
      (el) => el.textContent === "生成二维码",
    )!;
    expect(qr.disabled).toBe(false);
    await act(async () => qr.click());
    expect(request.createMobilePairingInvite).toHaveBeenCalledTimes(1);
    expect(container.querySelector('img[alt="手机配对二维码"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test.each([
  { status: "websocketTimeout", temp: false, hint: "尚未确认连接" },
  { status: "websocketUnavailable", temp: true, hint: "临时隧道的 WebSocket 不可用" },
])(
  "$status with temporary=$temp retries the probe after exactly five seconds",
  async ({ status, temp, hint }) => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const initial = {
      available: true,
      bound: false,
      enabled: false,
      persistent: false,
      origin: "https://fixture.example.test",
      instanceId: "desktop",
      quickTunnel: { active: temp },
      tunnel: { status, checkedAt: Date.now() },
    };
    request.getMobilePairingState.mockReset().mockResolvedValue(initial);
    request.refreshMobilePairingState
      .mockReset()
      .mockResolvedValueOnce(initial)
      .mockResolvedValue({
        ...initial,
        tunnel: { status: "reachable", checkedAt: Date.now() },
      });
    const qrButton = () =>
      [...container.querySelectorAll("button")].find((el) => el.textContent === "生成二维码")!;
    try {
      await act(async () => root.render(<MobilePairingSettings />));
      expect(container.textContent).toContain(hint);
      expect(container.textContent).toContain("5 秒后自动重试");
      expect(qrButton().disabled).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(4999));
      expect(request.refreshMobilePairingState).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(request.refreshMobilePairingState).toHaveBeenCalledTimes(2);
      expect(qrButton().disabled).toBe(false);
      expect(container.textContent).not.toContain(hint);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

test("scan and pickup retire the visible QR without allowing a replacement; later idle does not restore it", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const fresh: MobilePairingState = {
    available: true,
    bound: false,
    enabled: false,
    persistent: false,
    origin: "https://fixture.example.test",
    instanceId: "desktop",
    awaitingApproval: false,
    awaitingPickup: false,
    tunnel: { status: "reachable", checkedAt: Date.now() },
  };
  request.refreshMobilePairingState.mockReset().mockResolvedValue(fresh);
  request.getMobilePairingState
    .mockReset()
    .mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce({ ...fresh, awaitingApproval: true })
    .mockResolvedValueOnce({ ...fresh, awaitingPickup: true })
    .mockResolvedValue(fresh);
  request.createMobilePairingInvite
    .mockReset()
    .mockResolvedValue({ svg: "<svg/>", expiresAt: Date.now() + 120000 });
  const qrButton = () =>
    [...container.querySelectorAll("button")].find((el) => el.textContent === "生成二维码")!;
  const image = () => container.querySelector('img[alt="手机配对二维码"]');
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    await act(async () => qrButton().click());
    expect(image()).not.toBeNull();
    await advance(3000);
    expect(container.textContent).toContain("手机已扫码，等待输入配对码");
    expect(image()).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!.disabled,
    ).toBe(false);
    expect(qrButton().disabled).toBe(true);
    await act(async () => qrButton().click());
    await advance(1000);
    expect(container.textContent).toContain("等待手机领取凭据");
    expect(image()).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!.disabled,
    ).toBe(true);
    expect(qrButton().disabled).toBe(true);
    await act(async () => qrButton().click());
    expect(request.createMobilePairingInvite).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(qrButton().disabled).toBe(false);
    expect(image()).toBeNull();
    expect(container.textContent).not.toContain("二维码已过期");

    // A mutation can observe a claim that is already finished by the next
    // normal poll. The mutation state alone must retire the displayed QR.
    await act(async () => qrButton().click());
    expect(image()).not.toBeNull();
    request.setMobilePairingPersistent
      .mockReset()
      .mockResolvedValueOnce({ ...fresh, awaitingPickup: true });
    const persistence = [...container.querySelectorAll<HTMLInputElement>('[role="switch"]')].find(
      (el) => el.labels?.[0]?.querySelector("strong")?.textContent === "持久配对",
    )!;
    await act(async () => persistence.click());
    expect(request.setMobilePairingPersistent).toHaveBeenCalledWith({ persistent: true });
    expect(qrButton().disabled).toBe(false);
    expect(image()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("a late invite is not displayed on a consumed claim, even when an older idle poll resolves afterwards", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const fresh: MobilePairingState = {
    available: true,
    bound: false,
    enabled: false,
    persistent: false,
    origin: "https://fixture.example.test",
    instanceId: "desktop",
    awaitingApproval: false,
    tunnel: { status: "reachable", checkedAt: Date.now() },
  };
  const stale = deferredState();
  request.refreshMobilePairingState.mockReset().mockResolvedValue(fresh);
  request.getMobilePairingState
    .mockReset()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce({ ...fresh, awaitingApproval: true })
    .mockResolvedValue(fresh);
  let resolveInvite!: (invite: { svg: string; expiresAt: number }) => void;
  request.createMobilePairingInvite.mockReset().mockReturnValueOnce(
    new Promise((resolve) => {
      resolveInvite = resolve;
    }),
  );
  const qrButton = () =>
    [...container.querySelectorAll("button")].find((el) => el.textContent === "生成二维码")!;
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    await act(async () => qrButton().click());
    expect(qrButton().disabled).toBe(true);
    await act(async () => resolveInvite({ svg: "<svg/>", expiresAt: Date.now() + 120000 }));
    await act(async () => stale.resolve(fresh));
    expect(container.textContent).toContain("手机已扫码，等待输入配对码");
    expect(qrButton().disabled).toBe(true);
    expect(container.querySelector("img")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(qrButton().disabled).toBe(false);
    expect(container.querySelector("img")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("LAN requires explicit NIC selection and verified state; stop or process exit clears the invitation and restores fixed controls", async () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (el) => (el.getAttribute("aria-label") ?? el.textContent) === name,
    );
  const image = () => container.querySelector('img[alt="手机配对二维码"]');
  const address = "192.168.42.7";
  const origin = `https://${address}:49152`;
  const fixed = {
    available: true,
    bound: true,
    enabled: true,
    persistent: true,
    canConfigureOrigin: true,
    origin: "https://fixed.example.test",
    localOrigin: "http://127.0.0.1:8790",
    instanceId: "fixed",
    quickTunnel: { active: false },
    lanControl: { active: false, switching: false, addresses: [address] },
  };
  const pending = {
    available: false,
    bound: false,
    enabled: false,
    persistent: false,
    lanControl: { active: true, switching: false, addresses: [] },
  };
  const lan = { ...pending, available: true, lan: true, origin, instanceId: "lan" };
  request.refreshMobilePairingState.mockResolvedValue(fixed);
  request.getMobilePairingState.mockResolvedValue(lan);
  request.changeMobileLan
    .mockRejectedValueOnce(new Error("old server"))
    .mockResolvedValue({ changed: true });
  request.createMobilePairingInvite.mockImplementation(async () => ({
    svg: "<svg/>",
    expiresAt: Date.now() + 120000,
  }));
  const selectAddress = async () => {
    const select = container.querySelector<HTMLSelectElement>("select.settings-select")!;
    expect(select.value).toBe("");
    await act(async () => {
      select.value = address;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(channel(container, "自定义连接").checked).toBe(true);
    await act(async () => channel(container, "局域网直连").click());
    expect(button("启动局域网配对")?.disabled).toBe(true);
    expect(request.changeMobileLan).not.toHaveBeenCalled();
    expect(container.textContent).toContain("最长 12 小时");
    expect(container.textContent).toContain("隐藏到托盘不会停止");
    await selectAddress();
    await act(async () => button("启动局域网配对")?.click());
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "未能启动局域网配对",
    );
    await act(async () => channel(container, "自定义连接").click());
    expect(button("编辑服务地址")).toBeDefined();
    await act(async () => channel(container, "局域网直连").click());
    await selectAddress();
    request.refreshMobilePairingState.mockResolvedValueOnce(pending);
    await act(async () => button("启动局域网配对")?.click());
    expect(request.changeMobileLan).toHaveBeenLastCalledWith(
      { action: "start", address },
      { maxRequestTime: 25000 },
    );
    expect(button("生成二维码")?.disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(container.textContent).toContain(origin);
    expect(container.textContent).not.toContain("持久配对");
    expect(button("编辑服务地址")).toBeUndefined();
    expect(button("启动临时隧道")).toBeUndefined();
    expect(button("生成二维码")?.disabled).toBe(false);
    await act(async () => button("生成二维码")?.click());
    expect(image()).not.toBeNull();
    request.getMobilePairingState.mockResolvedValueOnce(fixed); // confirmed expiry / child exit
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(image()).toBeNull();
    expect(container.textContent).not.toContain(origin);
    expect(container.textContent).toContain("持久配对");
    await selectAddress();
    request.refreshMobilePairingState.mockResolvedValueOnce(lan);
    await act(async () => button("启动局域网配对")?.click());
    await act(async () => button("生成二维码")?.click());
    expect(image()).not.toBeNull();
    await act(async () => button("停止局域网配对")?.click());
    expect(request.changeMobileLan).toHaveBeenLastCalledWith(
      { action: "stop" },
      { maxRequestTime: 25000 },
    );
    expect(image()).toBeNull();
    expect(button("编辑服务地址")).toBeDefined();
    expect(container.textContent).toContain(fixed.origin);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test.each(["lan", "quick"] as const)(
  "browsing does not change an active %s connection or hide binding controls",
  async (mode) => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find(
        (element) => (element.getAttribute("aria-label") ?? element.textContent) === label,
      );
    const lan = mode === "lan";
    const fixed = {
      available: true,
      bound: true,
      enabled: true,
      persistent: true,
      origin: "https://fixed.example.test",
      canConfigureOrigin: true,
      instanceId: "fixed",
      lanControl: { active: false, switching: false, addresses: ["192.168.42.7"] },
      quickTunnel: { active: false },
      bindingId: "fixture-phone",
      permissions: {
        readProjects: true,
        otherModes: false,
        allowFull: false,
        createProject: false,
        createThread: false,
      },
    };
    const running = {
      ...fixed,
      lan: lan || undefined,
      lanControl: { ...fixed.lanControl, active: lan },
      quickTunnel: { active: !lan },
      canConfigureOrigin: false,
      persistent: false,
      origin: lan ? "https://192.168.42.7:49152" : "https://fixture.trycloudflare.com",
      instanceId: "temporary",
      awaitingApproval: true,
      tunnel: { status: "reachable" as const, checkedAt: Date.now() },
    };
    request.refreshMobilePairingState.mockResolvedValue(running);
    request.getMobilePairingState.mockResolvedValue(running);
    const rpc = lan ? request.changeMobileLan : request.changeMobileQuickTunnel;
    rpc.mockResolvedValue({ changed: true });
    try {
      await act(async () => root.render(<MobilePairingSettings />));
      const activeLabel = lan ? "局域网直连" : "临时公网连接";
      const stopLabel = lan ? "停止局域网配对" : "停止隧道";
      expect(channel(container, activeLabel).checked).toBe(true);
      const custom = channel(container, "自定义连接");
      await act(async () => {
        custom.focus();
        custom.click();
      });
      expect(custom.checked).toBe(true);
      expect(document.activeElement).toBe(custom);
      expect(button(stopLabel)?.disabled).toBe(false);
      expect(button("编辑服务地址")).toBeUndefined();
      const management = container.querySelector<HTMLDetailsElement>(
        ".settings-mobile-management",
      )!;
      expect(management.open).toBe(false);
      management.querySelector("summary")!.click();
      expect(management.open).toBe(true);
      expect(button("撤销配对")?.disabled).toBe(false);
      expect(management.textContent).toContain("已配对手机权限");
      expect(container.textContent).toContain(`当前连接：${activeLabel}`);
      expect(
        container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')?.disabled,
      ).toBe(false);
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(custom.checked).toBe(true);
      expect(document.activeElement).toBe(custom);
      for (const command of [
        request.changeMobileLan,
        request.changeMobileQuickTunnel,
        request.createMobilePairingInvite,
        request.setMobilePairingOrigin,
      ])
        expect(command).not.toHaveBeenCalled();
      request.refreshMobilePairingState.mockResolvedValueOnce(fixed);
      await act(async () => button(stopLabel)!.click());
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc.mock.calls[0]?.[0]).toEqual({ action: "stop" });
      expect(button("编辑服务地址")).toBeDefined();
      expect(container.textContent).toContain(fixed.origin);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

test("an unconfigured service recommends LAN and explains missing network addresses without starting anything", async () => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  request.refreshMobilePairingState.mockResolvedValue({
    available: true,
    bound: false,
    enabled: false,
    persistent: false,
    canConfigureOrigin: true,
    lanControl: { active: false, switching: false, addresses: [] },
    quickTunnel: { active: false },
  });
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(channel(container, "局域网直连").checked).toBe(true);
    expect(container.textContent).toContain("未找到可用的私网 IPv4");
    const controls = [...container.querySelectorAll("button")];
    expect(controls.find((button) => button.textContent === "启动局域网配对")?.disabled).toBe(true);
    expect(
      controls.find((button) => button.getAttribute("aria-label") === "刷新状态")?.disabled,
    ).toBe(false);
    expect(request.changeMobileLan).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("missing cloudflared notifies once across repeated status polls without duplicating service details", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const missing = {
    available: false,
    quickTunnel: { active: true, missing: true, retryAt: Date.now() + 60000 },
    detail: "无法启动 cloudflared。",
  };
  request.refreshMobilePairingState.mockReset().mockResolvedValue(missing);
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    const notice = () => document.querySelector('.app-notification [role="alert"]');
    expect(notice()?.textContent).toContain("无法启动 cloudflared");
    expect(box.textContent).not.toContain(missing.detail);
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".app-notification button")!.click(),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(request.refreshMobilePairingState.mock.calls.length).toBeGreaterThan(1);
    expect(notice()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("a managed cloudflared failure notifies again only after recovery", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const missing = { available: false, startupFailure: "cloudflaredUnavailable" };
  request.refreshMobilePairingState.mockReset().mockResolvedValue(missing);
  request.getMobilePairingState.mockReset().mockResolvedValue(missing);
  const notice = () => document.querySelector('.app-notification [role="alert"]');
  const poll = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
  };
  try {
    await act(async () => root.render(<MobilePairingSettings />));
    expect(notice()?.textContent).toContain("无法启动 cloudflared");
    await poll();
    await poll();
    expect(notice()).toBeNull();
    request.refreshMobilePairingState.mockResolvedValueOnce({ available: true });
    await poll();
    expect(notice()).toBeNull();
    await poll();
    expect(notice()?.textContent).toContain("无法启动 cloudflared");
    expect(box.textContent).not.toContain("无法启动 cloudflared");
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
