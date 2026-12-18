import { relative } from "node:path";
import { openAppServer } from "../client/appServer.ts";
import { asRecord } from "../turns/planMode.ts";
import type { HookCatalog } from "../../../shared/resources/hookCatalog.ts";

export function projectHookCatalog(response: unknown, cwd: string): HookCatalog {
  const data = asRecord(response)?.data;
  // Only one cwd was requested. Never combine entries for different projects.
  const entry = Array.isArray(data) && data.length === 1 && asRecord(data[0]);
  if (
    !entry ||
    typeof entry.cwd !== "string" ||
    relative(cwd, entry.cwd) !== "" ||
    !Array.isArray(entry.hooks) ||
    !Array.isArray(entry.errors) ||
    !Array.isArray(entry.warnings)
  )
    throw new Error("引擎返回的钩子清单不完整。");
  const hooks: HookCatalog["hooks"] = [];
  let issues = entry.errors.length + entry.warnings.length;
  for (const item of entry.hooks) {
    const hook = asRecord(item);
    if (typeof hook?.eventName !== "string" || typeof hook.enabled !== "boolean") {
      issues++;
      continue;
    }
    hooks.push({
      event: hook.eventName,
      enabled: hook.enabled,
      source: typeof hook.source === "string" ? hook.source : "unknown",
      handler: typeof hook.handlerType === "string" ? hook.handlerType : "unknown",
      trust: typeof hook.trustStatus === "string" ? hook.trustStatus : "unknown",
      ...(hook.source === "plugin" && typeof hook.pluginId === "string"
        ? { plugin: hook.pluginId }
        : {}),
    });
  }
  return { cwd, hooks, issues };
}
export async function readHookCatalog(cwd: string, binary: string | undefined, owner: AbortSignal) {
  const server = await openAppServer({
    workspace: cwd,
    binary,
    signal: AbortSignal.any([owner, AbortSignal.timeout(10000)]),
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return projectHookCatalog(await server.request("hooks/list", { cwds: [cwd] }), cwd);
  } finally {
    await server.close();
  }
}
