import { createHash } from "node:crypto";
import { asRecord } from "../turns/planMode.ts";
import { unsupportedGuiResource } from "../../../shared/computer/computerUse.ts";

export type PluginToolSource = {
  plugin: string | null;
  environment: string | null;
  fingerprint: string;
};
function sorted(_key: string, value: unknown) {
  const obj = asRecord(value);
  return obj
    ? Object.fromEntries(
        Object.keys(obj)
          .sort()
          .map((key) => [key, obj[key]]),
      )
    : value;
}

// Only the current thread's App Server inventory supplies ownership. MCP-supplied
// elicitation metadata, descriptions and tool annotations cannot establish it.
export function verifiedToolSource(
  page: unknown,
  server: string,
  tool: string,
  environment: string | null = null,
  registration?: unknown,
): PluginToolSource | undefined {
  const result = asRecord(page);
  if (!Array.isArray(result?.data) || result.nextCursor != null) return;
  const matches = result.data.filter(
    (entry) => entry?.name === server && (entry.environmentId ?? null) === environment,
  );
  if (matches.length !== 1) return;
  const row = matches[0];
  const descriptor = Object.values(asRecord(row.tools) ?? {})
    .map(asRecord)
    .find((x) => x?.name === tool);
  if (
    !descriptor ||
    row.toolsError != null ||
    (row.runtimeStatus != null && row.runtimeStatus !== "connected") ||
    !Object.hasOwn(row, "pluginId") ||
    (row.pluginId !== null && typeof row.pluginId !== "string")
  )
    return;
  const endpoint = asRecord(registration);
  if (
    row.pluginId === null &&
    (environment !== null ||
      !endpoint ||
      !(typeof endpoint.command === "string" || typeof endpoint.url === "string"))
  )
    return;
  return {
    plugin: row.pluginId,
    environment: row.environmentId ?? null,
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify(
          [row.httpOrigin ?? null, descriptor, row.pluginId === null ? endpoint : null],
          sorted,
        ),
      )
      .digest("hex"),
  };
}

export async function resolveToolSource(
  request: (method: string, params: object) => Promise<unknown>,
  cwd: string,
  threadId: string,
  server: string,
  tool: string,
  environment: unknown,
) {
  if (environment != null && typeof environment !== "string") return;
  const environmentId = environment ?? null;
  const page = await request("mcpServerStatus/list", {
    threadId,
    serverName: server,
    environmentId,
    detail: "toolsAndAuthOnly",
    limit: 100,
  });
  const source = verifiedToolSource(page, server, tool, environmentId);
  if (source || environmentId !== null) return source;
  const rows = asRecord(page)?.data;
  if (!Array.isArray(rows) || !rows.some((row) => row?.name === server && row.pluginId === null))
    return;
  const result = asRecord(await request("config/read", { cwd, includeLayers: false }));
  const servers = asRecord(asRecord(result?.config)?.mcp_servers);
  if (servers && Object.hasOwn(servers, server))
    return verifiedToolSource(page, server, tool, null, servers[server]);
}

export function pluginToolPolicy(
  source: PluginToolSource | undefined,
  server: string,
  meta: Record<string, unknown>,
) {
  const denied = unsupportedGuiResource(server) || unsupportedGuiResource(source?.plugin);
  const offered =
    meta.persist === "session" || (Array.isArray(meta.persist) && meta.persist.includes("session"));
  return {
    denied,
    remember:
      !denied &&
      !!source &&
      !meta.codex_sensitive_action &&
      !meta.codex_strict_auto_review &&
      offered,
  };
}
