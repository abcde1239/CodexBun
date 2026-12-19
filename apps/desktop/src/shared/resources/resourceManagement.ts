// Catalog navigation is not a resource kind. Retain the group wire field for RPC compatibility.
export type ResourceView =
  | "plugins"
  | "market"
  | "marketplaces"
  | "skills"
  | "tools"
  | "mcpServers"
  | "mcpTools";
export type ResourceGroup = ResourceView;
export type ResourceKind =
  | "plugin"
  | "marketplace"
  | "skill"
  | "host-tool"
  | "mcp-server"
  | "mcp-tool";
export type ResourceSourceType =
  | "local-marketplace" // File-backed catalog; may be a cached checkout.
  | "remote-marketplace" // Remote service catalog.
  | "git-marketplace" // Marketplace source explicitly configured as Git.
  | "configured"
  | "discovered"
  | "host-registry";
export type ResourceAvailability = "available" | "blocked" | "unavailable" | "unknown";
export type ResourceCatalogIdentity = {
  kind: ResourceKind;
  owner: "engine" | "host";
  sourceType: ResourceSourceType;
  // Provider identity is display metadata, never a consent or execution handle.
  provider?: string;
  // Availability reported by the source; neither an action state nor a per-turn grant.
  availability: ResourceAvailability;
  enabled?: boolean;
  featured?: true;
};
export type ResourceAction = "install" | "enable" | "disable" | "update" | "uninstall";
export type ManagedResource = Partial<ResourceCatalogIdentity> & {
  key: string;
  title: string;
  description: string;
  publisher?: string;
  starterPrompt?: string;
  source: string;
  category?: string;
  origin?: "public" | "personal" | "local";
  icon?: string;
  installed?: boolean;
  canUpdate?: true;
  canRemove?: true;
  pluginCount?: number;
  canBrowse?: true;
  // Compatibility UI action state; not a statement that a tool can run in a turn.
  state: "available" | "enabled" | "disabled" | "blocked";
};
// Existing consumers can still read older display rows. Production listings populate the metadata.
export type ManagedCatalogEntry = ManagedResource & ResourceCatalogIdentity;
export type ManagedCatalog = { entries: ManagedResource[]; partial: boolean };
export type ResourceChange =
  | { group: ResourceGroup; key: string; action: ResourceAction }
  | { group: "marketplaces"; key: string; action: "remove" }
  | {
      group: "market";
      action: "addMarketplace";
      source: string;
      refName?: string;
      sparsePaths?: string[];
    };
