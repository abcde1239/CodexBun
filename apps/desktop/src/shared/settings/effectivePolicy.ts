import type { MainChatPermissionMode } from "./permissions.ts";

export const engineChoices = {
  web_search: ["disabled", "cached", "live"],
  model_verbosity: ["low", "medium", "high"],
  model_reasoning_summary: ["auto", "concise", "detailed", "none"],
} as const;
export type EngineKey = keyof typeof engineChoices;
export type EngineOverrides = { [K in EngineKey]?: (typeof engineChoices)[K][number] };
export type SetEngineOverride = {
  [K in EngineKey]: { key: K; value: (typeof engineChoices)[K][number] | null };
}[EngineKey];
export type ConfigSource = { source: string; path?: string; disabled: boolean };
export type ConfigWarning = { message: string; path?: string };

export type PolicyKey =
  | "approval_policy"
  | "sandbox_mode"
  | "web_search"
  | "model_verbosity"
  | "model_reasoning_summary";
export type PolicyRow = { key: PolicyKey; value: string; source: string };
export type EffectivePolicy = {
  cwd: string;
  rows: PolicyRow[];
  overrides: EngineOverrides;
  layers: ConfigSource[];
  warnings: ConfigWarning[];
  readFailed?: boolean;
  allowedWebSearch?: string[];
  verifiedMode?: MainChatPermissionMode;
};
