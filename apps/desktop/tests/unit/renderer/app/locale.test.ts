// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vite-plus/test";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.resetModules();
});

test.each([
  ["zh-CN", "正在思考", "项目", "仅这一次"],
  ["en-US", "Thinking", "Projects", "Allow once"],
  ["ja-JP", "思考中", "プロジェクト", "今回のみ許可"],
])(
  "desktop locale %s is applied on the next launch without changing action scope",
  async (language, thinking, projects, once) => {
    const startup = await import("@codexbun/presentation/locale");
    expect(startup.locale).toBe("zh-CN");
    expect(startup.saveLocale(language)).toBe(true);
    expect(startup.saveLocale("unsupported")).toBe(false);
    expect(startup.locale).toBe("zh-CN");
    vi.resetModules();
    const { locale, selectMessages } = await import("@codexbun/presentation/locale");
    expect(locale).toBe(language);
    expect(selectMessages({ "zh-CN": { fallback: "中文" } }).fallback).toBe("中文");
    const { turnStatus, queuedMessages } = await import("@renderer/features/threads/locale");
    const { navigationMessages } = await import("@renderer/features/app/navigationLocale");
    const { computerApprovalButtonLabel } = await import("@codexbun/presentation/computerApproval");
    expect(navigationMessages.projects).toBe(projects);
    expect(turnStatus.processing).toBe(thinking);
    expect(queuedMessages.totalLabel(12)).toContain("12");
    expect(computerApprovalButtonLabel("once")).toBe(once);
    expect(
      new Set((["once", "task", "session", "chat"] as const).map(computerApprovalButtonLabel)).size,
    ).toBe(4);
  },
);

test("invalid preferences and blocked browser storage fall back safely", async () => {
  localStorage.setItem("codexbun.ui.locale", "constructor");
  expect((await import("@codexbun/presentation/locale")).locale).toBe("zh-CN");
  vi.resetModules();
  vi.stubGlobal("localStorage", {
    getItem() {
      throw Error("blocked");
    },
    setItem() {
      throw Error("blocked");
    },
  });
  const { locale, saveLocale } = await import("@codexbun/presentation/locale");
  expect(locale).toBe("zh-CN");
  expect(saveLocale("ja-JP")).toBe(false);
});

test.each([
  ["zh-CN", "已安装插件", "移除市场", "A2A · 实验性"],
  ["en-US", "Installed plugins", "Remove marketplace", "A2A · Experimental"],
  ["ja-JP", "インストール済みプラグイン", "マーケットプレイスを削除", "A2A · 試験機能"],
])(
  "localizes plugin management and experimental agent labels in %s",
  async (language, installed, remove, experimental) => {
    localStorage.setItem("codexbun.ui.locale", language);
    const { pluginMessages } =
      await import("@renderer/features/settings/components/extensions/pluginLocale");
    const { extensionMessages } =
      await import("@renderer/features/settings/components/extensions/extensionLocale");
    const { externalAgentMessages } = await import("@renderer/features/externalAgents/locale");
    expect(pluginMessages.page.installedPlugins).toBe(installed);
    expect(extensionMessages.remove).toBe(remove);
    expect(extensionMessages.removeDescription("Fixture-A")).toContain("Fixture-A");
    expect(externalAgentMessages.experimental).toBe(experimental);
  },
);
