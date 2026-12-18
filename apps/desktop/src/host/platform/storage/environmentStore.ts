import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { acquireEnvironmentLock } from "./fileLease.ts";
import { join } from "node:path";
import type { EnvironmentConfig, EnvironmentDefaults } from "@shared/settings/programming.ts";

const shells = ["powershell", "cmd", "bash", "wsl"];
const initialDefaults: EnvironmentDefaults = {
  revision: "empty",
  editor: "code",
  shell: "powershell",
};

function validateDefaults(value: EnvironmentDefaults): EnvironmentDefaults {
  if (
    !value ||
    !shells.includes(value.shell) ||
    !["code", "notepad", "system"].includes(value.editor) ||
    typeof value.revision !== "string"
  )
    throw new Error("环境配置无效。");
  return { revision: value.revision, editor: value.editor, shell: value.shell };
}

export function validateEnvironment(value: EnvironmentConfig) {
  validateDefaults(value);
  if (
    !Array.isArray(value.actions) ||
    value.actions.length > 32 ||
    new Set(value.actions.map((a) => a?.id)).size !== value.actions.length ||
    !value.actions.every(
      (a) =>
        a &&
        typeof a.id === "string" &&
        /^[a-z0-9_-]{1,48}$/i.test(a.id) &&
        typeof a.name === "string" &&
        /^[^\p{Cc}\p{Cf}]{1,80}$/u.test(a.name) &&
        typeof a.command === "string" &&
        a.command.trim() &&
        a.command.length <= 16000 &&
        !a.command.includes("\0") &&
        shells.includes(a.shell),
    )
  )
    throw new Error("环境配置无效。");
  return value;
}

async function readSaved<T>(path: string, validate: (value: T) => T): Promise<T | undefined> {
  try {
    return validate(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("环境配置无法读取，请先修复配置文件。");
  }
}

export function environmentStore(base: string) {
  const defaultsFile = join(base, "defaults.json");
  const file = (cwd: string) =>
    join(base, createHash("sha256").update(cwd).digest("hex") + ".json");
  async function readDefaults(): Promise<EnvironmentDefaults> {
    return (await readSaved(defaultsFile, validateDefaults)) ?? { ...initialDefaults };
  }
  async function read(cwd: string): Promise<EnvironmentConfig> {
    const project = await readSaved(file(cwd), validateEnvironment);
    if (project) return project;
    const defaults = await readDefaults();
    return {
      ...defaults,
      revision: defaults.revision === "empty" ? "empty" : "defaults:" + defaults.revision,
      actions: [],
    };
  }
  async function saveAt<T extends EnvironmentDefaults>(
    path: string,
    value: T,
    current: () => Promise<T>,
    inherited = false,
  ): Promise<T> {
    await mkdir(base, { recursive: true });
    const release = await acquireEnvironmentLock(path + ".lock");
    let releaseDefaults: (() => Promise<void>) | undefined;
    let temporary: string | undefined;
    try {
      // A project's first save compares its inherited revision and publishes an explicit override.
      if (inherited) releaseDefaults = await acquireEnvironmentLock(defaultsFile + ".lock");
      if ((await current()).revision !== value.revision)
        throw new Error("环境配置已变化，请重新载入。");
      const next = { ...value, revision: randomUUID() };
      temporary = path + "." + randomUUID() + ".tmp";
      await writeFile(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await rename(temporary, path);
      return next;
    } finally {
      try {
        if (temporary) await unlink(temporary).catch(() => {});
        await releaseDefaults?.();
      } finally {
        await release();
      }
    }
  }
  return {
    readDefaults,
    read,
    async saveDefaults(config: EnvironmentDefaults) {
      return saveAt(defaultsFile, validateDefaults(config), readDefaults);
    },
    async save(cwd: string, config: EnvironmentConfig) {
      validateEnvironment(config);
      const inherited = config.revision === "empty" || config.revision.startsWith("defaults:");
      return saveAt(file(cwd), config, () => read(cwd), inherited);
    },
  };
}
