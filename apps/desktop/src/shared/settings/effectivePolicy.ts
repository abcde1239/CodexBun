import type { MainChatPermissionMode } from "./permissions.ts";

export const engineChoices = {
  web_search: ["disabled", "cached", "live"],
  model_verbosity: ["low", "medium", "high"],
  model_reasoning_summary: ["auto", "concise", "detailed", "none"],
} as const;
export type EngineKey = keyof typeof engineChoices;
// Host-only preferences must never become command-line overrides.
export const enginePreferences = { ...engineChoices, native_memory: ["offer", "off"] } as const;
export type PreferenceKey = keyof typeof enginePreferences;
export type EngineOverrides = { [K in PreferenceKey]?: (typeof enginePreferences)[K][number] };
export type SetEngineOverride = {
  [K in PreferenceKey]: { key: K; value: (typeof enginePreferences)[K][number] | null };
}[PreferenceKey];
export type ConfigSource = { source: string; path?: string; disabled: boolean };
export type ConfigWarning = { message: string; path?: string };

export type PolicyKey =
  | "approval_policy"
  | "sandbox_mode"
  | "web_search"
  | "model_verbosity"
  | "model_reasoning_summary";
export type PolicyRow = { key: PolicyKey; value: string; source: string };
export type NativeMemorySnapshot = {
  state: "available" | "unavailable" | "inactive";
  ready?: boolean;
  consolidatedThreads?: number;
  summary: string | null;
  truncated?: boolean;
};
export type EffectivePolicy = {
  memoryThreadId?: string;
  cwd: string;
  rows: PolicyRow[];
  overrides: EngineOverrides;
  layers: ConfigSource[];
  warnings: ConfigWarning[];
  readFailed?: boolean;
  allowedWebSearch?: string[];
  verifiedMode?: MainChatPermissionMode;
};
