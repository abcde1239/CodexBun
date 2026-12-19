import { resourceDisplayName } from "@codexbun/presentation/resources";
import type { ManagedCatalog, ResourceGroup } from "@shared/resources/resourceManagement";
import type { ResourceBrowseResult } from "@codexbun/mobile-protocol/chats";
import { unsupportedGuiResource } from "@shared/computer/computerUse";
import { displayReads } from "../displayReads";
import { getDesktopRpc } from "../platform/electrobun";
import { observeResourceChanges } from "./resourceEvents";

const staleFor = 5 * 60_000;
const catalogs = displayReads<ManagedCatalog>(60_000, (value) => !value.partial, staleFor, 10_000);
const details = displayReads<Extract<ResourceBrowseResult, { kind: "plugin" }>>(
  60_000,
  undefined,
  staleFor,
);
observeResourceChanges(() => {
  catalogs.clear();
  details.clear();
});

const location =
  /[\\/@]|\b\d{1,3}(?:\.\d{1,3}){3}\b|\[[\da-f:]+\]|\b[\w.-]+:\d+\b|\blocalhost\b|(?:^|\s)(?:[\da-f]{0,4}:){2,}[\da-f:]+/i;
const dottedName = /\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi;
const commonDottedNames = /^(?:node|next|react|vue|nuxt|express|angular|d3)\.js$/i;

// Locations are data, not display names: even the first character can be significant.
export function isResourceLocation(value: string) {
  if (location.test(value)) return true;
  for (const [part] of value.matchAll(dottedName)) {
    if (!commonDottedNames.test(part)) return true;
  }
  return false;
}

export function managedCatalogKey(group: ResourceGroup, workspacePath?: string) {
  return group === "skills" ? JSON.stringify([group, workspacePath]) : group;
}

export function peekManagedResources(group: ResourceGroup, workspacePath?: string) {
  return catalogs.peek(managedCatalogKey(group, workspacePath));
}

type PluginGroup = "market" | "plugins";
export function managedPluginKey(group: PluginGroup, key: string, workspacePath?: string) {
  return JSON.stringify([group, key, workspacePath]);
}

export function peekManagedPlugin(group: PluginGroup, key: string, workspacePath?: string) {
  return details.peek(managedPluginKey(group, key, workspacePath));
}

export function readManagedPlugin(
  group: PluginGroup,
  key: string,
  workspacePath?: string,
  refresh = false,
) {
  return details.read(
    managedPluginKey(group, key, workspacePath),
    async () => {
      const value = await readManagedPluginSkill(group, key);
      if (value.kind !== "plugin") throw Error("Unexpected plugin detail");
      return value;
    },
    refresh,
  );
}

export async function readManagedPluginSkill(group: PluginGroup, key: string, skill?: string) {
  return (await getDesktopRpc()).request.browseManagedPlugin(
    { group, key, skill },
    { maxRequestTime: 16_000 },
  );
}

export function listManagedResources(
  group: ResourceGroup,
  workspacePath?: string,
  refresh = false,
) {
  // The host discovers skills against the selected project. The remaining groups
  // are installed for the current user or managed by the desktop host.
  const key = managedCatalogKey(group, workspacePath);
  return catalogs.read(
    key,
    async () => {
      const catalog = await (
        await getDesktopRpc()
      ).request.listManagedResources(
        group === "skills"
          ? { group, workspacePath: workspacePath ?? null, ...(refresh && { refresh: true }) }
          : { group, ...(refresh && group === "market" && { refresh: true }) },
        { maxRequestTime: 50_000 },
      );
      if (group === "mcpServers" || group === "marketplaces") return catalog;
      return {
        ...catalog,
        entries: catalog.entries
          .filter(
            (row) =>
              !(
                ["plugins", "market", "skills"].includes(group) &&
                unsupportedGuiResource(row.source)
              ),
          )
          .map((row) =>
            isResourceLocation(row.title) ? row : { ...row, title: resourceDisplayName(row.title) },
          ),
      };
    },
    refresh,
  );
}
