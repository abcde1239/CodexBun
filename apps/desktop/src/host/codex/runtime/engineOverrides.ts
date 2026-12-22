import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  engineChoices,
  enginePreferences,
  type PreferenceKey,
  type EngineKey,
  type EngineOverrides,
  type SetEngineOverride,
} from "../../../shared/settings/effectivePolicy.ts";

const keys = Object.keys(engineChoices) as EngineKey[];
const preferences = Object.keys(enginePreferences) as PreferenceKey[];
function validValue(key: PreferenceKey, value: unknown) {
  return enginePreferences[key].some((entry) => entry === value);
}

export function engineOverrideArgs(overrides?: EngineOverrides) {
  const args = keys.flatMap((key) => {
    const value = overrides?.[key];
    if (value === undefined) return [];
    if (!validValue(key, value)) throw new Error("无效的引擎设置。");
    return ["-c", key + "=" + JSON.stringify(value)];
  });
  if (overrides?.native_memory === "off")
    args.push("-c", "memories.use_memories=false", "-c", "memories.generate_memories=false");
  return args;
}

export function mainChatEngineKey(overrides?: EngineOverrides) {
  return JSON.stringify([engineOverrideArgs(overrides), overrides?.native_memory]);
}

export function createEngineOverrideStore(userData: string) {
  const dir = join(userData, "engine-settings");
  const file = (key: PreferenceKey) => join(dir, key + ".json");
  return {
    read(): EngineOverrides {
      const overrides: EngineOverrides = {};
      for (const key of preferences) {
        let value: unknown;
        try {
          value = JSON.parse(readFileSync(file(key), "utf8"));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw new Error("无法读取 CodexBun 引擎设置。");
        }
        if (!validValue(key, value)) throw new Error("无效的 CodexBun 引擎设置。");
        Object.assign(overrides, { [key]: value });
      }
      return overrides;
    },
    set(input: SetEngineOverride): boolean {
      if (
        !input ||
        typeof input.key !== "string" ||
        !Object.hasOwn(enginePreferences, input.key) ||
        (input.value !== null && !validValue(input.key, input.value))
      )
        throw new Error("无效的引擎设置。");
      const path = file(input.key);
      if (input.value === null) {
        rmSync(path, { force: true });
        return true;
      }
      mkdirSync(dir, { recursive: true });
      const temp = path + "." + randomUUID() + ".tmp";
      try {
        writeFileSync(temp, JSON.stringify(input.value), { flag: "wx", mode: 0o600 });
        renameSync(temp, path);
      } finally {
        rmSync(temp, { force: true });
      }
      return true;
    },
  };
}
