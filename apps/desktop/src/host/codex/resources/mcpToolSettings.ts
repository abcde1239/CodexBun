import { unsupportedGuiResource } from "../../../shared/computer/computerUse.ts";
import type { openAppServer } from "../client/appServer.ts";
import { asRecord } from "../turns/planMode.ts";
import { pluginMentionPath } from "./pluginMention.ts";
import type { ManagedCatalogEntry, ResourceAction } from "@shared/resources/resourceManagement.ts";
import { createHash } from "node:crypto";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];
const safe = (s: unknown): s is string =>
  typeof s === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(s);
export async function readMcpToolSettings(request: Request) {
  const config = asRecord(await request("config/read", { includeLayers: true }));
  const layers = config?.layers;
  const user =
    Array.isArray(layers) &&
    layers.find(
      (layer) => layer?.name?.type === "user" && !layer.name.profile && !layer.disabledReason,
    );
  if (typeof user?.version !== "string") throw new Error("无法读取用户配置版本。");
  const candidates = new Map<
    string,
    {
      address: string;
      serverName: string;
      entry: ManagedCatalogEntry & { apply?: (action: ResourceAction) => Promise<void> };
    }
  >();
  const registrations = new Map<string, number>();
  const unknownOwners = new Set<string>();
  let cursor: string | undefined;
  const cursors = new Set<string>();
  let partial = false;
  do {
    const page = await request("mcpServerStatus/list", {
      limit: 50,
      detail: "toolsAndAuthOnly",
      cursor,
    });
    if (!Array.isArray(page?.data)) throw new Error("无法读取 MCP 工具。");
    for (const server of page.data) {
      if (!safe(server?.name) || unsupportedGuiResource(server.name)) continue;
      const name = server.name;
      // As in call policy, only an explicitly null pluginId can identify a standalone server.
      if (
        !Object.hasOwn(server, "pluginId") ||
        (server.pluginId !== null &&
          (typeof server.pluginId !== "string" || !pluginMentionPath(server.pluginId)))
      ) {
        unknownOwners.add(name);
        partial = true;
        continue;
      }
      if (unsupportedGuiResource(server.pluginId)) continue;
      const segments = server.pluginId
        ? ["plugins", server.pluginId, "mcp_servers", name]
        : ["mcp_servers", name];
      const address = JSON.stringify(segments);
      registrations.set(address, (registrations.get(address) ?? 0) + 1);
      const environment = server.environmentId ?? null;
      if (environment !== null && !safe(environment)) {
        partial = true;
        continue;
      }
      const settings = (root: unknown) =>
        segments.reduce<unknown>((section, segment) => asRecord(section)?.[segment], root);
      const local = asRecord(settings(user.config));
      const effective = asRecord(settings(config?.config));
      // Changing one entry replaces the list. Preserve the other denied names
      // and check the user-layer version before applying a concurrent edit.
      if (!server.pluginId && !effective) continue;
      const localDeny: unknown = local?.disabled_tools ?? [];
      const effectiveDeny: unknown = effective?.disabled_tools ?? [];
      if (
        !Array.isArray(localDeny) ||
        !Array.isArray(effectiveDeny) ||
        ![...localDeny, ...effectiveDeny].every(safe)
      )
        continue;
      const fields = asRecord(server.tools);
      if (!fields || server.toolsError != null) partial = true;
      const denied = [...new Set<string>([...effectiveDeny, ...localDeny])];
      const available = Object.values(fields ?? {})
        .map((t) => asRecord(t)?.name)
        .filter(safe);
      for (const tool of new Set([...available, ...localDeny])) {
        const disabled = localDeny.includes(tool);
        if (!disabled && denied.includes(tool)) continue;
        const key = createHash("sha256")
          .update(JSON.stringify([...segments, tool, environment]))
          .digest("hex");
        if (candidates.has(key)) continue;
        candidates.set(key, {
          address,
          serverName: name,
          entry: {
            key,
            kind: "mcp-tool",
            owner: "engine",
            sourceType: "discovered",
            ...(server.pluginId && { provider: server.pluginId }),
            availability:
              server.toolsError != null ||
              ["failed", "authenticationRequired", "cancelled", "disabled"].includes(
                server.runtimeStatus,
              )
                ? "unavailable"
                : server.runtimeStatus === "connected" && available.includes(tool)
                  ? "available"
                  : "unknown",
            enabled: !disabled,
            title: tool,
            source: server.pluginId ? name + " · " + server.pluginId : name,
            description: "",
            state: disabled ? "disabled" : "enabled",
            async apply(action) {
              const result = asRecord(
                await request("config/value/write", {
                  keyPath: [...segments, "disabled_tools"]
                    .map((segment) => JSON.stringify(segment))
                    .join("."),
                  value:
                    action === "enable"
                      ? denied.filter((value) => value !== tool)
                      : [...denied, tool],
                  mergeStrategy: "replace",
                  expectedVersion: user.version,
                }),
              );
              if (result?.status !== "ok") throw new Error("MCP 工具设置未生效。");
            },
          },
        });
      }
    }
    if (page.nextCursor == null) break;
    if (
      typeof page.nextCursor !== "string" ||
      !page.nextCursor ||
      cursors.has(page.nextCursor) ||
      cursors.size >= 32
    )
      throw new Error("无效的 MCP 工具分页。");
    cursor = page.nextCursor;
    cursors.add(cursor);
  } while (cursor);
  const entries = [...candidates.values()].map(({ address, serverName, entry }) => {
    if (!unknownOwners.has(serverName) && registrations.get(address) === 1) return entry;
    // Config writes have no environment selector. Keep the sources visible but
    // do not let multiple runtime registrations share an editable row.
    partial = true;
    return { ...entry, apply: undefined, state: "blocked" as const };
  });
  return { entries, partial };
}
