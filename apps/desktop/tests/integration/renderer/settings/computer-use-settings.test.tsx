// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { BrowserSettings } from "@renderer/features/settings/components/browser/BrowserSettings";
import { ClearBrowserDialog } from "@renderer/features/settings/components/browser/ClearBrowserDialog";
import SettingsPage, {
  type SettingsPageProps,
} from "@renderer/features/settings/components/SettingsPage";
import { ComputerUseSettings } from "@renderer/features/settings/components/browser/ComputerUseSettings";
import { desktopPluginId } from "@shared/computer/computerUse";
import { listManagedResources } from "@renderer/services/composer/managedResources";
import type { ComputerTaskGrants } from "@shared/computer/computerUse";
import type { ChromiumBridgeCommand, ChromiumBridgeStatus } from "@shared/computer/chromiumBridge";
import type { ChromeTabCommand, ChromeTabStatus } from "@shared/computer/chromeTab";
import type { DailyChromeProfileSettings } from "@shared/computer/dailyChromeProfile";

const request = vi.hoisted(() => ({
  listOpenedSites: vi.fn(async () => []),
  clearOpenedSites: vi.fn(),
  clearBrowserSiteData: vi.fn(),
  openComputerBrowserProfile: vi.fn(),
  getDailyChromeProfileSettings: vi.fn(async (): Promise<DailyChromeProfileSettings> => ({
    chromeProfile: "",
    chromeProfiles: [],
  })),
  setDailyChromeProfile:
    vi.fn<(input: { chromeProfile: string }) => Promise<DailyChromeProfileSettings>>(),
  manageChromeTab: vi.fn(async (_command: ChromeTabCommand): Promise<ChromeTabStatus> => ({
    state: "idle",
  })),
  manageChromiumBridge: vi.fn(
    async (_command: ChromiumBridgeCommand): Promise<ChromiumBridgeStatus> => ({
      registration: "unsupported",
      share: "inactive",
    }),
  ),
  getScopedComputerEnabled: vi.fn(),
  getActiveComputerTask: vi.fn(async (): Promise<{ id: string } | null> => null),
  stopActiveComputerTask: vi.fn(async (_task: { id: string }) => true),
  promoteComputerTaskGrant: vi.fn(async (_grant: { id: string }) => true),
  setScopedComputerEnabled: vi.fn(),
  manageComputerStorage: vi.fn(async () => ({
    action: "inventory",
    inventory: {
      status: "ready",
      entries: [],
      totalBytes: 0,
      reclaimableBytes: 0,
      componentBytes: 0,
      policy: { budgetMiB: 100, unusedDays: 30 },
      overBudget: false,
    },
  })),
  listComputerTaskGrants: vi.fn(async (): Promise<ComputerTaskGrants> => ({ rows: [] })),
  revokeComputerTaskGrant: vi.fn<(grant: { id: string }) => Promise<boolean>>(),
  changeManagedResource: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));
vi.mock("@renderer/services/composer/managedResources", () => ({
  listManagedResources: vi.fn(),
}));

test("after a partial clear, retry applies only the category that failed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const completed = vi.fn();
  const historyCleared = vi.fn();
  const proto = HTMLDialogElement.prototype;
  const missing = (["showModal", "close"] as const).filter((method) => !proto[method]);
  for (const method of missing) {
    Object.defineProperty(proto, method, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = method === "showModal";
      },
    });
  }
  request.clearBrowserSiteData
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce({ pending: true });
  try {
    await act(async () =>
      root.render(
        <ClearBrowserDialog
          onClose={() => {}}
          onHistoryCleared={historyCleared}
          onComplete={completed}
        />,
      ),
    );
    const [history, data] = host.querySelectorAll<HTMLInputElement>('[type="checkbox"]');
    const remove = [...host.querySelectorAll("button")].find((b) => b.textContent === "删除数据")!;
    expect(data!.checked).toBe(true);
    await act(async () => history!.click());
    await act(async () => remove.click());
    expect(history!.checked).toBe(false);
    expect(data!.checked).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("浏览记录已清除");
    await act(async () => remove.click());
    expect(request.clearOpenedSites).toHaveBeenCalledTimes(1);
    expect(request.clearBrowserSiteData).toHaveBeenCalledTimes(2);
    expect(historyCleared).toHaveBeenCalledOnce();
    expect(completed).toHaveBeenCalledWith(expect.stringContaining("重启"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    for (const method of missing) Reflect.deleteProperty(proto, method);
    vi.unstubAllGlobals();
  }
});

test("daily Chrome settings recover a missing profile and distinguish profiles with the same name", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const fallback = {
    chromeProfile: "Profile 2",
    chromeProfiles: [
      { id: "Default", name: "工作", recent: false },
      { id: "Profile 1", name: "工作", recent: false },
    ],
  };
  request.getDailyChromeProfileSettings.mockResolvedValueOnce(fallback);
  request.setDailyChromeProfile
    .mockRejectedValueOnce(new Error("settings may already have changed"))
    .mockResolvedValueOnce({ ...fallback, chromeProfile: "" });
  try {
    await act(async () => root.render(<BrowserSettings />));
    const profile = [...host.querySelectorAll("select")].find(
      (control) =>
        document.getElementById(control.getAttribute("aria-labelledby")!)?.textContent ===
        "日常 Chrome 资料",
    )!;
    const description = document.getElementById(profile.getAttribute("aria-describedby")!);
    expect(profile.value).toBe("Profile 2");
    expect(profile.selectedOptions[0]?.disabled).toBe(true);
    expect(description?.textContent).toContain("所选资料已不可用");
    expect([...profile.options].find((option) => option.value === "last-used")?.disabled).toBe(
      true,
    );
    expect(
      [...profile.options].filter((option) => !option.disabled).map((option) => option.text),
    ).toEqual(["不指定", "工作（Default）", "工作（Profile 1）"]);

    const share = request.manageChromeTab.mock.calls.length;
    const launch = request.openComputerBrowserProfile.mock.calls.length;
    const choose = (value: string) => {
      profile.value = value;
      profile.dispatchEvent(new Event("change", { bubbles: true }));
    };
    await act(async () => choose("Profile 1"));
    expect(request.setDailyChromeProfile).toHaveBeenNthCalledWith(1, {
      chromeProfile: "Profile 1",
    });
    expect(profile.disabled).toBe(true);
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "无法确认",
    );

    // A timed out write may still succeed; re-read the saved value before accepting another edit.
    request.getDailyChromeProfileSettings.mockResolvedValueOnce({
      ...fallback,
      chromeProfile: "Profile 1",
    });
    await act(async () => {
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === "重新读取 Chrome 资料")!
        .click();
    });
    expect(profile.disabled).toBe(false);
    expect(profile.value).toBe("Profile 1");
    expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
    await act(async () => choose(""));
    expect(request.setDailyChromeProfile).toHaveBeenNthCalledWith(2, { chromeProfile: "" });
    expect(profile.value).toBe("");
    expect(request.manageChromeTab).toHaveBeenCalledTimes(share);
    expect(request.openComputerBrowserProfile).toHaveBeenCalledTimes(launch);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    request.getDailyChromeProfileSettings.mockReset();
    request.setDailyChromeProfile.mockReset();
  }
});

test("manual login opens the dedicated profile independently of the chat link destination and can retry after failure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<BrowserSettings />));
    const destination = [...host.querySelectorAll("select")].find(
      (control) =>
        document.getElementById(control.getAttribute("aria-labelledby")!)?.textContent ===
        "网页链接",
    )!;
    expect([...destination.options].map((option) => option.text)).toEqual([
      "系统默认浏览器",
      "内置浏览器",
    ]);
    const description = document.getElementById(destination.getAttribute("aria-describedby")!);
    expect(description?.textContent).toContain("聊天中的 HTTPS 链接");
    const open = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "打开专用 Chrome",
    )!;
    const help = document.getElementById(open.getAttribute("aria-describedby")!);
    expect(help?.textContent).toContain("使用单独的 Chrome 登录状态");
    expect(help?.textContent).toContain("@Computer 可沿用");
    await act(async () => {
      destination.value = "builtin";
      destination.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(request.openComputerBrowserProfile).not.toHaveBeenCalled();
    const launching = Promise.withResolvers<void>();
    request.openComputerBrowserProfile
      .mockReturnValueOnce(launching.promise)
      .mockResolvedValueOnce(undefined);
    await act(async () => {
      open.click();
      open.click();
    });
    expect(open.disabled).toBe(true);
    expect(request.openComputerBrowserProfile).toHaveBeenCalledExactlyOnceWith();
    await act(async () => launching.reject(new Error("未找到 Google Chrome。")));
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "未找到 Google Chrome。",
    );
    expect(open.disabled).toBe(false);
    await act(async () => open.click());
    expect(request.openComputerBrowserProfile).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".app-notification [role=alert]")).toBeNull();
    expect(host.textContent).not.toContain("已打开专用 Chrome");
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector(".loading-indicator")).toBeNull();
    expect(destination.value).toBe("builtin");
    expect(host.textContent).not.toContain("项目文件链接");

    const manage = host.querySelector<HTMLButtonElement>('[aria-label="管理浏览记录"]')!;
    await act(async () => manage.click());
    const history = host.querySelector('section[aria-label="浏览记录"]')!;
    expect(history).toBeTruthy();
    expect(document.activeElement).toBe(history.querySelector("input[type=search]"));
    expect(history.querySelector('[aria-label="前进到浏览记录"]')).toBeNull();
    expect(history.textContent).not.toContain("清除浏览数据");
    const back = history.querySelector<HTMLButtonElement>('[aria-label="返回浏览器设置"]')!;
    await act(async () => back.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("管理浏览记录");
    expect(host.textContent).toContain("清除浏览数据");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem("codexBun.browser.web");
    vi.unstubAllGlobals();
  }
});

test.each(["enabled", "disabled", "available"] as const)(
  "driver preparation and recovery ignore the %s retired plugin",
  async (state) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const initial = Promise.withResolvers<boolean>();
    const preparing = Promise.withResolvers<boolean>();
    vi.mocked(listManagedResources).mockResolvedValue({
      entries: [
        {
          source: desktopPluginId,
          key: "plugin",
          title: "Windows Desktop",
          description: "",
          state,
        },
      ],
      partial: false,
    });
    request.getScopedComputerEnabled
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(false);
    request.setScopedComputerEnabled
      .mockReturnValueOnce(preparing.promise)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    try {
      await act(async () => root.render(<ComputerUseSettings />));
      const control = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
      expect(control.disabled).toBe(true);
      expect(control.labels?.[0].textContent).toContain("@Computer");
      expect(host.querySelector(".computer-control details")).toBeNull();
      expect(host.textContent).not.toContain("权限与屏幕内容");
      await act(async () => initial.resolve(false));
      expect(control.disabled).toBe(false);
      expect(control.checked).toBe(false);
      await act(async () => control.click());
      expect(request.setScopedComputerEnabled).toHaveBeenLastCalledWith(
        { enabled: true },
        { maxRequestTime: 190_000 },
      );
      expect(host.textContent).toContain("正在准备电脑操控");
      expect(control.checked).toBe(false);
      expect(control.disabled).toBe(true);
      await act(async () => preparing.reject(new Error("cua-driver download failed (HTTP 503).")));
      expect(control.disabled).toBe(true);
      expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
        "HTTP 503",
      );
      const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "重新读取")!;
      await act(async () => retry.click());
      expect(control.checked).toBe(false);
      expect(control.disabled).toBe(false);
      await act(async () => control.click());
      expect(control.checked).toBe(true);
      await act(async () => control.click());
      expect(control.checked).toBe(false);
      const pluginSwitch = host.querySelectorAll<HTMLInputElement>('input[role="switch"]')[1];
      expect(pluginSwitch).toBeUndefined();
      expect(host.textContent).not.toContain("Windows Desktop");
      expect(listManagedResources).not.toHaveBeenCalled();
      expect(request.changeManagedResource).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

function installGrantDialogs() {
  const proto = HTMLDialogElement.prototype;
  const missing = (["showModal", "close"] as const).filter((method) => !proto[method]);
  for (const method of missing)
    Object.defineProperty(proto, method, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = method === "showModal";
        if (!this.open) this.dispatchEvent(new Event("close"));
      },
    });
  return () => {
    for (const method of missing) Reflect.deleteProperty(proto, method);
  };
}

test("lists and revokes named computer-task grants independently of plugin grants", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const restore = installGrantDialogs();
  const site = "https://example.test:8443";
  const revoke = Promise.withResolvers<boolean>();
  request.listComputerTaskGrants.mockResolvedValueOnce({
    rows: [
      {
        id: "chat-grant",
        kind: "session",
        label: "此聊天",
        workspacePath: "project",
        threadId: "chat",
      },
      { id: "site-grant", kind: "app", label: site },
      {
        id: "review-grant",
        kind: "review-delegation",
        scope: "session",
        label: "审核委托",
        recipientLabel: "Review model",
        workspacePath: "project",
        threadId: "chat",
      },
    ],
  });
  request.revokeComputerTaskGrant
    .mockRejectedValueOnce(Error("offline"))
    .mockReturnValueOnce(revoke.promise);
  try {
    await act(async () => root.render(<ComputerUseSettings />));
    expect(host.textContent).not.toContain(site);
    const manage = host.querySelector<HTMLButtonElement>('[aria-label="管理电脑操控授权"]')!;
    await act(async () => manage.click());
    expect(request.listComputerTaskGrants).toHaveBeenLastCalledWith(undefined);
    const panel = host.querySelector('[aria-label="已记住的电脑任务授权"]')!;
    const refresh = panel.querySelector<HTMLButtonElement>('[aria-label="刷新电脑任务授权"]')!;
    const [session, delegation, app] =
      panel.querySelectorAll<HTMLButtonElement>('[aria-label^="撤销"]');
    expect(session.getAttribute("aria-label")).toContain("单个聊天");
    expect(app.getAttribute("aria-label")).toContain(site);
    expect(app.getAttribute("aria-label")).toContain("跨聊天");
    expect(delegation.getAttribute("aria-label")).toContain("临时授权");
    expect(delegation.closest(".settings-center-form-row")?.textContent).toContain(
      "审核模型：Review model",
    );
    expect(
      delegation.closest(".settings-center-form-row")?.querySelectorAll("button"),
    ).toHaveLength(1);
    await act(async () => app.click());
    expect(panel.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => {
      app.click();
      app.click();
    });
    expect(app.disabled).toBe(true);
    expect(request.revokeComputerTaskGrant.mock.calls).toEqual([
      [{ id: "site-grant" }],
      [{ id: "site-grant" }],
    ]);
    await act(async () => revoke.resolve(true));
    expect(panel.textContent).toContain("已撤销");
    expect(panel.contains(app)).toBe(false);
    expect(panel.contains(session)).toBe(true);
    expect(document.activeElement).toBe(refresh);
    expect(host.textContent).not.toContain("已记住的插件会话授权");
    request.revokeComputerTaskGrant.mockResolvedValueOnce(true);
    await act(async () => delegation.click());
    expect(request.revokeComputerTaskGrant).toHaveBeenLastCalledWith({ id: "review-grant" });
    expect(panel.contains(delegation)).toBe(false);
    await act(async () =>
      panel.querySelector<HTMLButtonElement>('[aria-label="关闭授权管理"]')!.click(),
    );
    expect(panel.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(manage);
  } finally {
    restore();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test("requires confirmation before promoting a read grant and stops only the displayed task", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const grant = {
    id: "chat-read",
    kind: "capability",
    scope: "chat",
    capability: "read",
    label: "计算器",
    recipientLabel: "Fixture model",
    workspacePath: "project",
    threadId: "chat",
  } as const;
  request.listComputerTaskGrants.mockResolvedValueOnce({ rows: [grant] }).mockResolvedValueOnce({
    rows: [{ ...grant, scope: "persistent", workspacePath: undefined, threadId: undefined }],
  });
  request.getActiveComputerTask.mockResolvedValueOnce({ id: "task-to-stop" });
  request.stopActiveComputerTask.mockResolvedValueOnce(false);
  const restore = installGrantDialogs();
  try {
    await act(async () => root.render(<ComputerUseSettings />));
    const grants = host.querySelector('[aria-label="已记住的电脑任务授权"]')!;
    await act(async () =>
      grants.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click(),
    );
    expect(grants.textContent).toContain("接收方：Fixture model");
    const promote = grants.querySelector<HTMLButtonElement>('button[aria-label^="长期记住"]')!;
    await act(async () => promote.click());
    const dialog = () => grants.querySelector<HTMLDialogElement>("dialog.permission-detail[open]")!;
    const [cancel] = dialog().querySelectorAll("button");
    expect(document.activeElement).toBe(cancel);
    expect(request.promoteComputerTaskGrant).not.toHaveBeenCalled();
    await act(async () => cancel.click());
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(promote);
    await act(async () => promote.click());
    await act(async () => dialog().querySelectorAll("button")[1]!.click());
    expect(request.promoteComputerTaskGrant).toHaveBeenCalledExactlyOnceWith({ id: "chat-read" });
    expect(grants.querySelector('[aria-label="跨聊天"]')?.textContent).toContain("读取文字与控件");
    const task = host.querySelector('[aria-label="本次电脑任务"]')!;
    await act(async () => task.querySelector("button")!.click());
    expect(request.stopActiveComputerTask).toHaveBeenCalledExactlyOnceWith({ id: "task-to-stop" });
    expect(
      document.querySelector('.app-notification[data-type="info"] [role="status"]')?.textContent,
    ).toContain("这项电脑任务已结束");
    expect(task.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    restore();
    vi.unstubAllGlobals();
  }
});

test("daily Chrome requires explicit window and tab selections, then lets the user disconnect", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.manageChromeTab.mockClear().mockImplementation(async (command) => {
    switch (command.action) {
      case "discover":
        return { state: "windows", choices: [{ id: "win-a", label: "窗口 1 · Chrome" }] };
      case "attach":
        return {
          state: "tabs",
          choices: [
            { id: "tab-b", label: "https://example.test · 示例" },
            { id: "tab-c", label: "https://example.test · 示例" },
          ],
        };
      case "share":
        return { state: "connected", origin: "https://example.test" };
      default:
        return { state: "idle" };
    }
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const actions = () => request.manageChromeTab.mock.calls.map(([command]) => command);
  try {
    await act(async () => root.render(<BrowserSettings />));
    const panel = host.querySelector(".chrome-tab-settings")!;
    const button = (name: string) =>
      [...panel.querySelectorAll("button")].find((control) => control.textContent === name)!;
    expect(actions()).toEqual([{ action: "status" }]);
    await act(async () => button("选择窗口").click());
    expect(button("连接此窗口").disabled).toBe(true);
    expect(panel.textContent).toContain("远程调试设置不会自动恢复");
    expect(panel.textContent).toContain("所有标签页的标题和网址");
    expect(document.activeElement).toBe(panel.querySelector("input"));
    expect(actions()).toEqual([{ action: "status" }, { action: "discover" }]);
    await act(async () => panel.querySelector("input")!.click());
    expect(actions()).toHaveLength(2);
    await act(async () => {
      button("连接此窗口").click();
      button("连接此窗口").click();
    });
    expect(actions().slice(2)).toEqual([{ action: "attach", id: "win-a" }]);
    const approveTab = button("同意本机读取并连接");
    expect(approveTab.disabled).toBe(true);
    const consent = document.getElementById(approveTab.getAttribute("aria-describedby")!);
    expect(consent?.textContent).toContain("在本机读取此标签页的网页文字和控件");
    expect(consent?.textContent).toContain("驱动也可能先读到新网页");
    expect(consent?.textContent).toContain("不截图、不保存或转发网页快照");
    expect(panel.querySelector("input")!.checked).toBe(false);
    expect(panel.textContent).toContain("https://example.test · 示例（标签页 1）");
    expect(panel.textContent).toContain("https://example.test · 示例（标签页 2）");
    await act(async () => panel.querySelectorAll("input")[1]!.click());
    await act(async () => button("同意本机读取并连接").click());
    expect(actions().slice(3)).toEqual([{ action: "share", id: "tab-c", localReadConsent: true }]);
    expect(panel.querySelector('[role="status"]')?.textContent).toContain("https://example.test");
    expect(panel.textContent).not.toContain("示例");
    expect(document.activeElement).toBe(button("断开"));
    await act(async () => button("断开").click());
    expect(actions().at(-1)).toEqual({ action: "disconnect" });
    expect(document.querySelector('.app-notification [role="status"]')?.textContent).toContain(
      "标签页仍保留",
    );
    expect(document.activeElement).toBe(button("选择窗口"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.manageChromeTab.mockReset();
    vi.unstubAllGlobals();
  }
});

test("cancel supersedes a late Chrome attachment; leaving settings cancels only unfinished choices", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const attach = Promise.withResolvers<ChromeTabStatus>();
  request.manageChromeTab.mockClear().mockImplementation(async (command) => {
    if (command.action === "discover")
      return { state: "windows", choices: [{ id: "win-a", label: "窗口 1 · Chrome" }] };
    if (command.action === "attach") return attach.promise;
    return { state: "idle" };
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<BrowserSettings />));
    const panel = host.querySelector(".chrome-tab-settings")!;
    const button = (name: string) =>
      [...panel.querySelectorAll("button")].find((control) => control.textContent === name)!;
    const cancel = () =>
      button("取消").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await act(async () => button("选择窗口").click());
    await act(async () => panel.querySelector("input")!.click());
    await act(async () => button("连接此窗口").click());
    expect(panel.textContent).toContain("请留意 Chrome 的确认提示");
    await act(async () => cancel());
    expect(document.activeElement).toBe(button("选择窗口"));
    await act(async () =>
      attach.resolve({ state: "tabs", choices: [{ id: "late", label: "晚到结果" }] }),
    );
    expect(panel.textContent).not.toContain("晚到结果");
    await act(async () => button("选择窗口").click());
    const history = host.querySelector<HTMLButtonElement>('[aria-label="管理浏览记录"]')!;
    await act(async () => history.click());
    expect(host.querySelector(".chrome-tab-settings")).toBeNull();
    expect(request.manageChromeTab.mock.calls.map(([command]) => command.action)).toEqual([
      "status",
      "discover",
      "attach",
      "disconnect",
      "discover",
      "disconnect",
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.manageChromeTab.mockReset();
    vi.unstubAllGlobals();
  }
});

test("settings does not poll the tab and refreshes an established connection only on request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  request.manageChromeTab
    .mockReset()
    .mockResolvedValue({ state: "connected", origin: "https://example.test" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const history = () => host.querySelector<HTMLButtonElement>('[aria-label="管理浏览记录"]')!;
  try {
    await act(async () => root.render(<BrowserSettings />));
    expect(request.manageChromeTab.mock.calls.map(([command]) => command.action)).toEqual([
      "status",
    ]);
    await act(async () => vi.advanceTimersByTimeAsync(9_000));
    expect(request.manageChromeTab).toHaveBeenCalledTimes(1);
    const refresh = [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "刷新状态",
    )!;
    await act(async () => refresh.click());
    expect(document.activeElement).toBe(refresh);
    expect(request.manageChromeTab.mock.calls.map(([command]) => command.action)).toEqual([
      "status",
      "refresh",
    ]);
    await act(async () => history().click());
    await act(async () => vi.advanceTimersByTimeAsync(9_000));
    expect(request.manageChromeTab).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.manageChromeTab.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test("disconnecting an existing connection reports uncertainty until the host confirms it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.manageChromeTab
    .mockReset()
    .mockImplementation(async (command) =>
      command.action === "status"
        ? { state: "connected", origin: "https://example.test" }
        : { state: "idle" },
    );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const reconnect = Promise.withResolvers<ChromeTabStatus>();
  try {
    await act(async () => root.render(<BrowserSettings />));
    const panel = host.querySelector(".chrome-tab-settings")!;
    const button = (text: string) =>
      [...panel.querySelectorAll("button")].find((control) => control.textContent === text)!;
    request.manageChromeTab
      .mockReturnValueOnce(reconnect.promise)
      .mockRejectedValueOnce(new Error("RPC failed"));
    await act(async () => button("断开").click());
    expect(button("断开").disabled).toBe(true);
    expect(panel.querySelector('[role="status"]')?.textContent).toBe("正在断开…");
    await act(async () =>
      reconnect.resolve({ state: "connected", origin: "https://example.test" }),
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
        "无法确认共享是否已断开",
      );
      expect(document.querySelector('.app-notification [role="status"]')).toBeNull();
      expect(document.activeElement).toBe(button("重试断开"));
      await act(async () => button("重试断开").click());
    }
    expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
    expect(document.querySelector('.app-notification [role="status"]')?.textContent).toContain(
      "已断开，标签页仍保留。远程调试设置不会自动恢复",
    );
    expect(document.activeElement).toBe(button("选择窗口"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.manageChromeTab.mockReset();
    vi.unstubAllGlobals();
  }
});

test("only browser settings offer manual bridge setup and wait for explicit consent", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const enableResult = Promise.withResolvers<ChromiumBridgeStatus>();
  const options = { maxRequestTime: 30000 };
  const selector = '[aria-label="CodexBun Chrome 扩展"]';
  request.manageChromiumBridge
    .mockClear()
    .mockResolvedValueOnce({ registration: "missing", share: "inactive" })
    .mockReturnValueOnce(enableResult.promise)
    .mockResolvedValueOnce({ registration: "registered", share: "inactive" });
  try {
    await act(async () => root.render(<ComputerUseSettings />));
    expect(host.querySelector(selector)).toBeNull();
    expect(request.manageChromiumBridge).not.toHaveBeenCalled();

    await act(async () => root.render(<BrowserSettings />));
    expect(request.manageChromiumBridge).toHaveBeenCalledExactlyOnceWith(
      { action: "status" },
      options,
    );
    const section = host.querySelector(selector)!;
    const button = (label: string) =>
      [...section.querySelectorAll("button")].find((control) => control.textContent === label);
    const enable = button("允许并配置本机桥接")!;
    expect(
      document.getElementById(enable.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("为当前 Windows 用户注册本机桥接");
    expect(button("打开扩展目录")).toBeUndefined();
    enable.focus();
    await act(async () => enable.click());
    expect(enable.getAttribute("aria-disabled")).toBe("true");
    await act(async () => enable.click());
    expect(request.manageChromiumBridge.mock.calls).toEqual([
      [{ action: "status" }, options],
      [{ action: "enable" }, options],
    ]);
    await act(async () => enableResult.resolve({ registration: "registered", share: "inactive" }));
    expect(section.textContent).toContain("打开 Chrome 扩展浮窗，选择「共享标签页」");
    expect(section.textContent).toContain("切换标签页不会自动共享");
    expect(section.textContent).toContain("也共享此标签页");
    expect(section.textContent).toContain("已共享的标签页跳到不同来源或关闭时，只移除该页");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("刷新 Chrome 扩展桥接状态");
    const installation = section.querySelector("details")!;
    expect(installation.open).toBe(false);
    await act(async () => installation.querySelector("summary")!.click());
    expect(installation.open).toBe(true);
    expect(installation.querySelector("summary")?.textContent).toBe("如何在 Chrome 中加载扩展");
    expect(installation.textContent).toContain("chrome://extensions");
    expect(installation.textContent).toContain("加载已解压的扩展程序");
    await act(async () => button("打开扩展目录")!.click());
    expect(request.manageChromiumBridge).toHaveBeenLastCalledWith(
      { action: "openExtensionDirectory" },
      options,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.manageChromiumBridge.mockReset();
    vi.unstubAllGlobals();
  }
});

test("extension bridge settings distinguish registration and sharing and revoke only the share", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  request.manageChromiumBridge
    .mockClear()
    .mockResolvedValueOnce({ registration: "registered", share: "active" })
    .mockResolvedValueOnce({ registration: "registered", share: "inactive" })
    .mockResolvedValueOnce({ registration: "disabled", share: "inactive" });
  try {
    await act(async () => root.render(<BrowserSettings />));
    const section = host.querySelector('[aria-label="CodexBun Chrome 扩展"]')!;
    const button = (label: string) =>
      [...section.querySelectorAll("button")].find((b) => b.textContent === label);
    expect(section.textContent).toContain("本机桥接已启用");
    expect(section.textContent).toContain("标签页正在共享");
    expect(section.querySelector(".chromium-bridge-actions button")).toBe(button("停止全部共享"));
    button("停止全部共享")?.focus();
    await act(async () => button("停止全部共享")!.click());
    expect(request.manageChromiumBridge).toHaveBeenLastCalledWith(
      { action: "revoke" },
      { maxRequestTime: 30000 },
    );
    expect(section.textContent).toContain("本机桥接已启用");
    expect(section.textContent).toContain("当前没有共享");
    expect(button("停止全部共享")).toBeUndefined();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("刷新 Chrome 扩展桥接状态");
    const closeBridge = button("关闭桥接")!;
    const stopOptions = closeBridge.closest("details")!;
    expect(stopOptions.open).toBe(false);
    await act(async () => stopOptions.querySelector("summary")!.click());
    await act(async () => closeBridge.click());
    expect(request.manageChromiumBridge).toHaveBeenLastCalledWith(
      { action: "disable" },
      { maxRequestTime: 30000 },
    );
    expect(section.textContent).toContain("本机桥接已关闭");
    expect(button("允许并配置本机桥接")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test("extension bridge refreshes on window focus without competing with a pending action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const revokeResult = Promise.withResolvers<ChromiumBridgeStatus>();
  const returnedStatus = Promise.withResolvers<ChromiumBridgeStatus>();
  const options = { maxRequestTime: 30000 };
  request.manageChromiumBridge
    .mockClear()
    .mockResolvedValueOnce({ registration: "registered", share: "active" })
    .mockReturnValueOnce(revokeResult.promise)
    .mockReturnValueOnce(returnedStatus.promise)
    .mockRejectedValueOnce(new Error("status unavailable"))
    .mockResolvedValueOnce({ registration: "registered", share: "inactive" });
  try {
    await act(async () => root.render(<BrowserSettings />));
    const section = host.querySelector('[aria-label="CodexBun Chrome 扩展"]')!;
    const stop = [...section.querySelectorAll("button")].find(
      (button) => button.textContent === "停止全部共享",
    )!;
    const refresh = section.querySelector<HTMLButtonElement>(
      '[aria-label="刷新 Chrome 扩展桥接状态"]',
    )!;
    stop.focus();
    await act(async () => stop.click());
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(request.manageChromiumBridge.mock.calls).toEqual([
      [{ action: "status" }, options],
      [{ action: "revoke" }, options],
    ]);
    await act(async () => revokeResult.reject(new Error("revoke unavailable")));
    expect(document.activeElement).toBe(refresh);
    const stopWarning = document.querySelector('.app-notification [role="alert"]')!;
    expect(stopWarning.textContent).toContain("未能确认共享已停止");
    expect(stopWarning.textContent).toContain("在 Chrome 扩展浮窗中选择「停止共享」");
    expect(section.textContent).not.toContain("打开 Chrome 扩展浮窗，选择「共享标签页」");

    const installation = section.querySelector("summary")!;
    installation.focus();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(request.manageChromiumBridge).toHaveBeenCalledTimes(3);
    expect(request.manageChromiumBridge).toHaveBeenLastCalledWith({ action: "status" }, options);
    await act(async () =>
      returnedStatus.resolve({ registration: "registered", share: "inactive" }),
    );
    expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
    expect(section.textContent).toContain("打开 Chrome 扩展浮窗，选择「共享标签页」");
    expect(document.activeElement).toBe(installation);

    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(document.activeElement).toBe(installation);
    expect(section.textContent).toContain("暂时无法确认共享状态");
    expect(section.textContent).toContain("请先刷新状态");
    expect(section.textContent).toContain("在 Chrome 扩展浮窗中选择「停止共享」");
    expect(section.textContent).toContain("停止全部共享");
    expect(section.textContent).toContain("关闭所有已共享的标签页");
    expect(section.textContent).not.toContain("打开 Chrome 扩展浮窗，选择「共享标签页」");
    expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();

    await act(async () => refresh.click());
    expect(request.manageChromiumBridge).toHaveBeenCalledTimes(5);
    expect(section.textContent).toContain("当前没有共享");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    request.manageChromiumBridge.mockReset();
    vi.unstubAllGlobals();
  }
  window.dispatchEvent(new Event("focus"));
  expect(request.manageChromiumBridge).not.toHaveBeenCalled();
});

test("managing Chrome opens the bridge settings and restores focus on return without writing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  request.manageChromiumBridge.mockResolvedValueOnce({
    registration: "registered",
    share: "inactive",
  });
  request.manageChromiumBridge.mockClear();
  try {
    await act(async () =>
      root.render(
        <SettingsPage
          titleId="settings"
          initialSection="computerUse"
          appearance={{} as SettingsPageProps["appearance"]}
          typography={{} as SettingsPageProps["typography"]}
        />,
      ),
    );
    const manage = () =>
      host.querySelector<HTMLButtonElement>('[aria-label="管理 Google Chrome"]')!;
    expect(request.manageChromiumBridge).not.toHaveBeenCalled();
    manage().focus();
    await act(async () => manage().click());
    expect(document.activeElement).toBe(host.querySelector("[data-settings-chrome-bridge]"));
    const back = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "返回电脑操控",
    )!;
    await act(async () => back.click());
    expect(document.activeElement).toBe(manage());
    expect(request.manageChromiumBridge.mock.calls.map(([command]) => command.action)).toEqual([
      "status",
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    agent.mockRestore();
    request.manageChromiumBridge.mockReset();
    vi.unstubAllGlobals();
  }
});
