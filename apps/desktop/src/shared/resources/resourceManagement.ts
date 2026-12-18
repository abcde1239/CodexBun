export type ResourceGroup =
  | "plugins"
  | "market"
  | "marketplaces"
  | "skills"
  | "tools"
  | "mcpServers"
  | "mcpTools";
export type ResourceAction = "install" | "enable" | "disable" | "update" | "uninstall";
export type ManagedResource = {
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
  state: "available" | "enabled" | "disabled" | "blocked";
};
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
