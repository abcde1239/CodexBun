import { openAppServer } from "../client/appServer.ts";
import { isAbsolute, join } from "node:path";
import { asRecord } from "./planMode.ts";
import {
  engineChoices,
  type ConfigSource,
  type ConfigWarning,
  type EffectivePolicy,
  type EngineKey,
  type EngineOverrides,
  type PolicyKey,
  type PolicyRow,
} from "../../../shared/settings/effectivePolicy.ts";

const values: Record<PolicyKey, readonly string[]> = {
  approval_policy: ["never", "on-request", "untrusted", "on-failure"],
  sandbox_mode: ["read-only", "workspace-write", "danger-full-access"],
  ...engineChoices,
};
const sources: Record<string, string> = {
  packagedDefaults: "内置配置",
  mdm: "设备管理",
  system: "系统配置",
  enterpriseManaged: "组织策略",
  user: "用户配置",
  project: "项目配置",
  sessionFlags: "启动参数",
  legacyManagedConfigTomlFromFile: "托管配置文件",
  legacyManagedConfigTomlFromMdm: "托管设备配置",
};
export function projectPolicy(response: unknown, overrides: EngineOverrides = {}): PolicyRow[] {
  const receipt = asRecord(response);
  const config = asRecord(receipt?.config);
  if (!config) throw new Error("无法读取引擎配置。");
  const origins = asRecord(receipt?.origins);
  return (Object.keys(values) as PolicyKey[]).map((key) => {
    const raw = config[key];
    const layer = asRecord(asRecord(origins?.[key])?.name);
    const type = layer?.type;
    let value = raw == null ? "引擎未返回具体值" : "当前版本无法识别";
    if (typeof raw === "string" && values[key].includes(raw)) value = raw;
    const granular = key === "approval_policy" && asRecord(asRecord(raw)?.granular);
    if (granular) {
      const switches = [
        ["sandbox_approval", "沙箱例外"],
        ["rules", "规则"],
        ["skill_approval", "技能"],
        ["request_permissions", "权限请求"],
        ["mcp_elicitations", "MCP 交互"],
      ] as const;
      const reported = switches
        .filter(([field]) => typeof granular[field] === "boolean")
        .map(([field, label]) => label + (granular[field] ? "开" : "关"));
      value = reported.length ? "按操作审批 · " + reported.join("、") : "按操作审批";
    }
    const source =
      typeof type === "string" && Object.hasOwn(sources, type)
        ? type === "user" && layer?.profile
          ? "用户配置档案"
          : sources[type]
        : "引擎未标明来源";
    const appSource =
      type === "sessionFlags" &&
      Object.hasOwn(overrides, key) &&
      overrides[key as EngineKey] === raw;
    return { key, value, source: appSource ? "CodexBun 启动参数" : source };
  });
}

function publicPath(value: unknown) {
  return typeof value === "string" &&
    value.length <= 4096 &&
    isAbsolute(value) &&
    !/[\r\n\t]/.test(value)
    ? value
    : undefined;
}

export function policyLayers(layers: unknown): ConfigSource[] {
  if (!Array.isArray(layers)) return [];
  return layers.slice(0, 128).flatMap((entry: unknown) => {
    const layer = asRecord(entry);
    const name = asRecord(layer?.name);
    const type = name?.type;
    if (typeof type !== "string" || !Object.hasOwn(sources, type)) return [];
    const folder = type === "project" && publicPath(name?.dotCodexFolder);
    const path = folder
      ? join(folder, "config.toml")
      : ["system", "user", "packagedDefaults", "legacyManagedConfigTomlFromFile"].includes(type)
        ? publicPath(name?.file)
        : undefined;
    return [
      {
        source: type === "user" && name?.profile ? "用户配置档案" : sources[type],
        ...(path && { path }),
        disabled: typeof layer?.disabledReason === "string",
      },
    ];
  });
}

export function policyWarning(params: unknown): ConfigWarning | undefined {
  const fields = asRecord(params);
  if (typeof fields?.summary !== "string") return;
  // Warning details can quote TOML, environment values and credentials. Only expose
  // setting identifiers from the engine's ignored-key diagnostics.
  const diagnostic =
    fields.summary.slice(0, 8192) +
    "\n" +
    (typeof fields.details === "string" ? fields.details.slice(0, 8192) : "");
  const keys = [...diagnostic.matchAll(/`([A-Za-z_][\w.-]{0,127})` is ignored\b/g)].map(
    (match) => match[1],
  );
  let message = "引擎报告了配置警告。";
  if (keys.length) message = "引擎已忽略配置项：" + [...new Set(keys)].slice(0, 32).join("、");
  else if (/unrecognized configuration setting/i.test(diagnostic))
    message = "引擎发现无法识别的配置项。";
  else if (fields.summary.startsWith("Project-local config"))
    message = "项目尚未受信任，项目配置已停用。";
  else if (fields.summary.startsWith("Error parsing rules")) message = "引擎无法解析自定义规则。";
  const path = publicPath(fields.path);
  return { message, ...(path && { path }) };
}

export async function readEffectivePolicy(
  cwd: string,
  binary: string | undefined,
  owner: AbortSignal,
  overrides: EngineOverrides = {},
): Promise<Omit<EffectivePolicy, "cwd" | "verifiedMode">> {
  let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
  const warnings: ConfigWarning[] = [];
  try {
    server = await openAppServer({
      workspace: cwd,
      binary,
      purpose: "effective-policy",
      engineOverrides: overrides,
      signal: AbortSignal.any([owner, AbortSignal.timeout(10000)]),
      onNotification(packet) {
        if (packet.method !== "configWarning" || warnings.length >= 32) return;
        const warning = policyWarning(packet.params);
        if (warning) warnings.push(warning);
      },
      onDisconnect() {},
    });
    const config = await server.request("config/read", { cwd, includeLayers: true });
    const requirements = await server.request("configRequirements/read", {}).catch(() => undefined);
    const allowed = asRecord(requirements?.requirements)?.allowedWebSearchModes;
    return {
      rows: projectPolicy(config, overrides),
      layers: policyLayers(config?.layers),
      warnings,
      overrides,
      ...(Array.isArray(allowed) && {
        allowedWebSearch: engineChoices.web_search.filter((value) => allowed.includes(value)),
      }),
    };
  } catch {
    owner.throwIfAborted();
    return { rows: [], layers: [], warnings, overrides, readFailed: true };
  } finally {
    await server?.close();
  }
}
