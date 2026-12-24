// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { CliDiagnosticSettings } from "@renderer/features/settings/components/general/CliDiagnosticSettings";
import { EffectivePolicySettings } from "@renderer/features/settings/components/permissions/EffectivePolicySettings";

const { diagnose, readPolicy, chooseCli, management } = vi.hoisted(() => ({
  diagnose: vi.fn(),
  readPolicy: vi.fn(),
  chooseCli: vi.fn(),
  management: {
    readNativeMemory: vi.fn(),
    setEngineOverride: vi.fn(),
    getCliUpdateState: vi.fn(),
    setCliAutoUpdate: vi.fn(),
    checkCliUpdate: vi.fn(),
    useSystemCli: vi.fn(),
  },
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({
    request: {
      diagnoseCodexCli: diagnose,
      chooseCodexCliPath: chooseCli,
      getEffectivePolicy: readPolicy,
      ...management,
    },
  }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const idle = { enabled: false, phase: "idle", version: null, checkedAt: null, error: null };
beforeEach(() => {
  management.getCliUpdateState.mockResolvedValue(idle);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

test("missing CLI exposes a manually copyable install command and clears it after a successful retry", async () => {
  diagnose
    .mockResolvedValueOnce({ status: "unavailable", source: "PATH", missingInstallation: true })
    .mockResolvedValueOnce({ status: "ready", source: "PATH", version: "1.0.0" });
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () => root.render(<CliDiagnosticSettings />));
  expect(host.querySelector("code")?.textContent).toBe("npm install -g @openai/codex");
  expect(writeText).not.toHaveBeenCalled();
  await click("复制 Codex CLI 安装命令");
  expect(
    [...document.querySelectorAll('.app-notification [role="alert"]')]
      .map((item) => item.textContent)
      .join(),
  ).toContain("手动复制");
  await click("复制 Codex CLI 安装命令");
  expect(writeText).toHaveBeenLastCalledWith("npm install -g @openai/codex");
  expect(document.querySelector(".app-notifications")?.textContent).toContain("已复制安装命令");
  await click("重新检测 Codex CLI");
  expect(host.textContent).toContain("1.0.0");
  expect(host.textContent).not.toContain("npm install");
});

test("native config location remains accessible on an engine error and distinguishes a missing file", async () => {
  readPolicy.mockRejectedValue(new Error("offline"));
  const reveal = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => root.render(<EffectivePolicySettings onRevealUserConfig={reveal} />));
  expect([...host.querySelectorAll("h3")].map((node) => node.textContent)).toEqual([
    "智能体配置",
    "智能体默认设置",
  ]);
  const permission = host.querySelector("select")!;
  await act(async () => {
    permission.value = "request-approval";
    permission.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(localStorage.getItem("codexBun.permissions.defaultMode")).toBe("request-approval");
  localStorage.removeItem("codexBun.permissions.defaultMode");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "无法读取引擎配置",
  );
  expect(reveal).not.toHaveBeenCalled();
  await click("在文件管理器中定位用户 config.toml");
  expect(
    [...document.querySelectorAll('.app-notification [role="alert"]')]
      .map((item) => item.textContent)
      .join(),
  ).toContain("未找到用户 config.toml");
  await click("在文件管理器中定位用户 config.toml");
  expect(reveal.mock.calls).toEqual([[], []]);
  expect(document.querySelector(".app-notifications")?.textContent).toContain(
    "已请求在文件管理器中定位",
  );
});

test("selecting and resetting the CLI re-read its launch source and preserve host-pinned paths", async () => {
  const initial = {
    status: "ready",
    source: "PATH",
    version: "0.172.0",
    selection: { path: null, locked: false },
  };
  const path = "C:/tools/codex.exe";
  diagnose
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({
      ...initial,
      source: "CodexBun",
      path,
      selection: { path, locked: false },
    })
    .mockResolvedValueOnce({
      ...initial,
      selection: { path: null, locked: true },
      source: "CODEXBUN_CODEX_BINARY",
    });
  await act(async () => root.render(<CliDiagnosticSettings />));
  await click("选择 Codex CLI 可执行文件");
  expect(chooseCli.mock.calls[0]?.[0]).toEqual({ action: "choose", expected: null });
  expect(host.textContent).toContain(path);
  await click("恢复默认 CLI 路径");
  expect(chooseCli.mock.calls[1]?.[0]).toEqual({ action: "reset", expected: path });
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="选择 Codex CLI 可执行文件"]')?.disabled,
  ).toBe(true);
});

test("checks the private copy under a custom path, polls while the check is pending, and refreshes the actual source", async () => {
  vi.useFakeTimers();
  const custom = {
    status: "ready",
    version: "0.1",
    source: "CodexBun",
    path: "C:/custom/codex.exe",
    selection: { path: "C:/custom/codex.exe", locked: false },
  };
  diagnose.mockResolvedValue(custom);
  let finish!: (value: unknown) => void;
  management.checkCliUpdate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => root.render(<CliDiagnosticSettings />));
  await click("检查并更新");
  expect(management.checkCliUpdate.mock.calls[0]?.[1].maxRequestTime).toBeGreaterThan(300_000);
  management.getCliUpdateState.mockResolvedValue({ ...idle, phase: "updating" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6_000);
  });
  expect(host.textContent).toContain("正在更新托管版本");
  expect(host.querySelector<HTMLInputElement>('[role="switch"]')?.disabled).toBe(true);
  let finishStaleRead!: (value: unknown) => void;
  management.getCliUpdateState.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishStaleRead = resolve;
      }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  await act(async () => finish({ ...idle, version: "1.2", checkedAt: Date.now() }));
  await act(async () => finishStaleRead({ ...idle, phase: "updating" }));
  expect(diagnose).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("C:/custom/codex.exe");
  expect(host.textContent).toContain("1.2");
  expect(chooseCli).not.toHaveBeenCalled();
  const count = management.getCliUpdateState.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(management.getCliUpdateState).toHaveBeenCalledTimes(count);
});

test("disabling automatic updates keeps the managed copy, and system recovery clears it separately", async () => {
  const installed = { ...idle, enabled: true, version: "1.2" };
  const diagnostic = { status: "ready", version: "1.2", selection: { path: null, locked: false } };
  diagnose.mockResolvedValue({ ...diagnostic, source: "CodexBun 托管" });
  management.getCliUpdateState.mockResolvedValue(installed);
  management.setCliAutoUpdate.mockResolvedValue({ ...installed, enabled: false });
  management.useSystemCli.mockResolvedValue(idle);
  await act(async () => root.render(<CliDiagnosticSettings />));
  const toggle = host.querySelector<HTMLInputElement>('[role="switch"]')!;
  await act(async () => toggle.click());
  expect(management.setCliAutoUpdate.mock.calls[0]?.[0]).toEqual({ enabled: false });
  expect(management.setCliAutoUpdate.mock.calls[0]?.[1].maxRequestTime).toBeGreaterThan(300_000);
  expect(toggle.checked).toBe(false);
  expect(host.textContent).toContain("CodexBun 托管");
  expect(management.useSystemCli).not.toHaveBeenCalled();
  diagnose.mockResolvedValue({ ...diagnostic, source: "PATH" });
  await click("恢复使用系统 CLI");
  expect(management.useSystemCli).toHaveBeenCalledOnce();
  expect(host.querySelector("dd")?.textContent).toBe("PATH");
  expect(host.textContent).not.toContain("恢复使用系统 CLI");
});

test("a long-running background update stops polling and can re-read the completed state", async () => {
  vi.useFakeTimers();
  management.getCliUpdateState.mockResolvedValue({ ...idle, phase: "checking" });
  diagnose.mockResolvedValue({ status: "ready", version: "1", source: "PATH" });
  await act(async () => root.render(<CliDiagnosticSettings />));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(13 * 60_000);
  });
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "状态刷新已暂停",
  );
  const count = management.getCliUpdateState.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(management.getCliUpdateState).toHaveBeenCalledTimes(count);
  management.getCliUpdateState.mockResolvedValue(idle);
  await click("重新读取更新状态");
  expect(diagnose).toHaveBeenCalledTimes(2);
});

test("CLI settings provide managed updates without a custom arguments editor", async () => {
  diagnose.mockResolvedValue({ status: "ready", version: "1", source: "PATH" });
  await act(async () => root.render(<CliDiagnosticSettings />));
  expect(host.textContent).toContain("自动更新托管 CLI");
  expect(host.textContent).not.toMatch(/自定义启动参数|支持的参数与示例|保存参数|恢复默认参数/);
  expect(host.querySelector("textarea")).toBeNull();
  management.checkCliUpdate.mockResolvedValue(idle);
  await click("检查并更新");
  expect(management.checkCliUpdate).toHaveBeenCalledOnce();
});

test("memory preference follows the host receipt and resets to inheritance", async () => {
  const report = { rows: [], overrides: {}, warnings: [], layers: [] };
  readPolicy
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ ...report, overrides: { native_memory: "offer" } })
    .mockResolvedValueOnce({ ...report, overrides: { native_memory: "off" } })
    .mockResolvedValue(report);
  management.setEngineOverride.mockResolvedValue(true);
  await act(async () => root.render(<EffectivePolicySettings />));
  const select = host.querySelector<HTMLSelectElement>('select[name="native_memory"]')!;
  for (const value of ["offer", "off", ""]) {
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(management.setEngineOverride).toHaveBeenLastCalledWith({
      key: "native_memory",
      value: value || null,
    });
    expect(select.value).toBe(value);
  }
});

test("memory preview is opt-in, text-only, and discards its content when closed", async () => {
  readPolicy.mockResolvedValue({
    rows: [],
    overrides: {},
    warnings: [],
    layers: [],
    memoryThreadId: "live",
  });
  management.readNativeMemory
    .mockResolvedValueOnce({ state: "available", summary: "<img src=x>" })
    .mockResolvedValueOnce({ state: "available", summary: null });
  await act(async () => root.render(<EffectivePolicySettings workspacePath="project" />));
  expect(management.readNativeMemory).not.toHaveBeenCalled();
  await click("查看记忆摘要");
  expect(host.textContent).toContain("<img src=x>");
  expect(host.querySelector("img[src=x]")).toBeNull();
  await click("收起记忆摘要");
  expect(host.textContent).not.toContain("<img src=x>");
  await click("查看记忆摘要");
  expect(host.textContent).toContain("暂无可显示的记忆摘要");
  expect(management.readNativeMemory).toHaveBeenCalledTimes(2);
});
