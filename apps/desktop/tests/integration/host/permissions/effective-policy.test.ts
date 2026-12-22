import { expect, test } from "vite-plus/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policyLayers, policyWarning, projectPolicy } from "@host/codex/turns/effectivePolicy.ts";
import {
  createEngineOverrideStore,
  engineOverrideArgs,
  mainChatEngineKey,
} from "@host/codex/runtime/engineOverrides.ts";

test("projects only known policy fields and their per-key origins", () => {
  const result = projectPolicy({
    config: {
      approval_policy: { granular: { rules: true } },
      sandbox_mode: "workspace-write",
      web_search: "private-unknown-value",
      model_verbosity: "high",
      model_reasoning_summary: "concise",
      provider: "secret",
    },
    origins: {
      approval_policy: { name: { type: "project", dotCodexFolder: "private-path" } },
      sandbox_mode: { name: { type: "user", profile: "private-profile" } },
      model_verbosity: { name: { type: "user" } },
      model_reasoning_summary: { name: { type: "sessionFlags" } },
    },
  });
  expect(result).toEqual([
    { key: "approval_policy", value: "按操作审批 · 规则开", source: "项目配置" },
    { key: "sandbox_mode", value: "workspace-write", source: "用户配置档案" },
    { key: "web_search", value: "当前版本无法识别", source: "引擎未标明来源" },
    { key: "model_verbosity", value: "high", source: "用户配置" },
    { key: "model_reasoning_summary", value: "concise", source: "启动参数" },
  ]);
  expect(projectPolicy({ config: { web_search: null } })[2].value).toBe("引擎未返回具体值");
  expect(() => projectPolicy({})).toThrow();
});

test("preserves absence and withholds unsupported engine output values", () => {
  const rows = projectPolicy({ config: { model_reasoning_summary: "private-text" } });
  expect(rows.slice(-2).map((row) => row.value)).toEqual(["引擎未返回具体值", "当前版本无法识别"]);
});

test("independent app instances patch only the selected allowlisted child flag and reset it", () => {
  const dir = mkdtempSync(join(tmpdir(), "engine-overrides-"));
  try {
    const first = createEngineOverrideStore(dir);
    const second = createEngineOverrideStore(dir);
    expect(first.read()).toEqual({});
    first.set({ key: "native_memory", value: "offer" });
    expect(second.read()).toEqual({ native_memory: "offer" });
    expect(engineOverrideArgs(second.read())).toEqual([]);
    expect(mainChatEngineKey(second.read())).not.toBe(mainChatEngineKey({}));
    second.set({ key: "native_memory", value: "off" });
    expect(engineOverrideArgs(first.read())).toEqual([
      "-c",
      "memories.use_memories=false",
      "-c",
      "memories.generate_memories=false",
    ]);
    second.set({ key: "native_memory", value: null });
    expect(first.read()).toEqual({});
    first.set({ key: "model_verbosity", value: "low" });
    second.set({ key: "web_search", value: "disabled" });
    expect(engineOverrideArgs(first.read())).toEqual([
      "-c",
      'web_search="disabled"',
      "-c",
      'model_verbosity="low"',
    ]);
    expect(() =>
      first.set({ key: "sandbox_mode", value: "danger-full-access" } as never),
    ).toThrow();
    expect(() =>
      first.set({ key: "model_verbosity", value: "high\napproval_policy=never" } as never),
    ).toThrow();
    second.set({ key: "web_search", value: null });
    expect(first.read()).toEqual({ model_verbosity: "low" });
    first.set({ key: "model_verbosity", value: null });
    expect(engineOverrideArgs(second.read())).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only reports app ownership when value and engine origin match", () => {
  const overrides = { web_search: "live" } as const;
  const row = (value: string, type: string) =>
    projectPolicy(
      {
        config: { web_search: value },
        origins: { web_search: { name: { type } } },
      },
      overrides,
    ).find((entry) => entry.key === "web_search");
  expect(row("live", "sessionFlags")?.source).toBe("CodexBun 启动参数");
  expect(row("disabled", "enterpriseManaged")).toEqual({
    key: "web_search",
    value: "disabled",
    source: "组织策略",
  });
  expect(row("cached", "sessionFlags")?.source).toBe("启动参数");
});

test("layer and warning projection only returns source metadata and ignored key names", () => {
  const path = join(tmpdir(), "config.toml");
  const result = policyLayers([
    { name: { type: "user", file: path }, config: { token: "private" }, version: "private" },
    { name: { type: "project", dotCodexFolder: tmpdir() }, disabledReason: "private" },
    { name: { type: "enterpriseManaged", id: "private", file: path } },
  ]);
  expect(result).toEqual([
    { source: "用户配置", path, disabled: false },
    { source: "项目配置", path, disabled: true },
    { source: "组织策略", disabled: false },
  ]);
  expect(
    policyWarning({
      summary:
        "Codex is ignoring 1 unrecognized configuration setting.\n session-flags: `typo_setting` is ignored.",
      details: "token=private",
      path,
    }),
  ).toEqual({ message: "引擎已忽略配置项：typo_setting", path });
  expect(policyWarning({ summary: "private invalid config", details: "private" })).toEqual({
    message: "引擎报告了配置警告。",
  });
});
