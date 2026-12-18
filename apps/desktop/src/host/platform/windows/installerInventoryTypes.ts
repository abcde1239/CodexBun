export type InstallerComponentRow = {
  status: "missing" | "compatible" | "incompatible" | "unknown";
  installedVersion?: string;
  availableVersion?: string;
  updateMode?: "plugin-market";
};

export type InstallerComponentAction =
  | { action: "install" }
  | { action: "update"; fromVersion: string; targetVersion: string }
  | { action: "repair"; fromVersion?: string; targetVersion: string };

export type InstallerInventoryOptions = {
  userData: string;
  signal: AbortSignal;
  offline: boolean;
};

export type InstallerComponentOutcome =
  | "installed"
  | "updated"
  | "existing"
  | "disabled"
  | "unavailable";
