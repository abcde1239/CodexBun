import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import definitions from "@shared/resources/bundledOfficeDefinitions.json" with { type: "json" };

const { marketplace, version, plugins } = definitions;
const primary = "openai-primary-runtime";
type Request = (method: string, params: object) => Promise<unknown>;
type Runtime = { payload: string; bun: string };
let runtime: Runtime | undefined;

export function configureBundledOffice(next: Runtime | undefined) {
  invalidateOfficePreparation();
  runtime = next;
}

export function desktopBundledOfficeRuntime(bun: string): Runtime {
  return { bun, payload: resolve(dirname(bun), "../Resources/app/office") };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function hasBundledOfficeRuntime() {
  const current = runtime;
  return !!current && !!(await exists(join(current.payload, "office.js")))?.isFile();
}

async function ownDirectory(parent: string, name: string) {
  const path = join(parent, name);
  const before = await exists(path);
  if (!before)
    await mkdir(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path)))
    throw Error("The Office plugin cache directory is redirected.");
  return path;
}

function files(name: string) {
  return [join(".codex-plugin", "plugin.json"), join("skills", name, "SKILL.md")];
}

const staging = new Map<string, Promise<boolean>>();
async function stagePlugin(cache: string, payload: string, name: string) {
  const root = await ownDirectory(cache, marketplace);
  const folder = await ownDirectory(root, name);
  const installed = join(folder, version);
  const source = join(payload, "plugins", name);
  const entries = files(name);
  async function verify() {
    const versions = await readdir(folder);
    if (
      versions.some((entry) => entry !== version) ||
      !(await exists(installed))?.isDirectory() ||
      relative(installed, await realpath(installed))
    )
      return false;
    return (
      await Promise.all(
        entries.map(async (entry) => {
          const path = join(installed, entry);
          if (!(await exists(path))?.isFile() || relative(path, await realpath(path))) return false;
          return (await readFile(path)).equals(await readFile(join(source, entry)));
        }),
      )
    ).every(Boolean);
  }
  if ((await readdir(folder)).length) return verify();
  const temp = await mkdtemp(join(root, ".stage-"));
  try {
    for (const entry of entries) {
      const target = join(temp, entry);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(source, entry), target, constants.COPYFILE_EXCL);
    }
    try {
      await rename(temp, installed);
    } catch (error) {
      if (!(await exists(installed))) throw error;
    }
    return verify();
  } finally {
    if ((await exists(temp))?.isDirectory() && relative(temp, await realpath(temp)) === "")
      await rm(temp, { recursive: true, force: true });
  }
}

type OfficeLaunch = { args: string[]; env: NodeJS.ProcessEnv };
const prepared = new Map<string, { until: number; result: OfficeLaunch | undefined }>();
const preparing = new Map<
  string,
  {
    controller: AbortController;
    result: Promise<OfficeLaunch | undefined>;
    callers: number;
  }
>();

export function invalidateOfficePreparation() {
  prepared.clear();
  for (const task of preparing.values()) task.controller.abort();
  preparing.clear();
}

async function scope(engine: string, args: string[], cwd: string, home: string) {
  const paths = [
    engine,
    ...args.filter(isAbsolute),
    join(home, "config.toml"),
    join(home, "managed_config.toml"),
    ...plugins.map(({ official }) => join(home, "plugins", "cache", primary, official)),
  ];
  if (process.env.ProgramData) {
    const system = join(process.env.ProgramData, "OpenAI", "Codex");
    paths.push(join(system, "config.toml"), join(system, "requirements.toml"));
  }
  for (let folder = cwd; ; folder = dirname(folder)) {
    paths.push(join(folder, ".codex", "config.toml"), join(folder, ".codex", "requirements.toml"));
    if (folder === dirname(folder)) break;
  }
  const revisions = await Promise.all(
    paths.map(async (path) => {
      const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      });
      return info ? [info.size, info.mtimeMs, info.ctimeMs, info.ino] : null;
    }),
  );
  return JSON.stringify([home, cwd, engine, args, runtime, revisions]);
}

export async function prepareOfficeLaunch(
  engine: string,
  args: string[],
  cwd: string,
  caller: AbortSignal | undefined,
  probe: (signal: AbortSignal) => Promise<{ request: Request; close: () => Promise<void> }>,
) {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const key = await scope(engine, args, cwd, home);
  caller?.throwIfAborted();
  const cached = prepared.get(key);
  if (cached && cached.until > Date.now()) return cached.result;
  prepared.delete(key);

  let task = preparing.get(key);
  if (!task) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
    const result = (async () => {
      const server = await probe(signal);
      try {
        const launch = await bundledOfficeLaunch(server.request, cwd, signal, home);
        signal.throwIfAborted();
        if ((await scope(engine, args, cwd, home)) !== key) return;
        signal.throwIfAborted();
        prepared.set(key, { until: Date.now() + 15_000, result: launch });
        if (prepared.size > 48) prepared.delete(prepared.keys().next().value!);
        return launch;
      } finally {
        await server.close();
      }
    })().finally(() => {
      if (preparing.get(key)?.controller === controller) preparing.delete(key);
    });
    task = { controller, result, callers: 0 };
    preparing.set(key, task);
  }
  task.callers++;
  let abort: (() => void) | undefined;
  try {
    if (!caller) return await task.result;
    return await Promise.race([
      task.result,
      new Promise<never>((_, reject) => {
        abort = () => reject(caller.reason);
        caller.addEventListener("abort", abort, { once: true });
        if (caller.aborted) abort();
      }),
    ]);
  } finally {
    if (abort) caller?.removeEventListener("abort", abort);
    if (--task.callers === 0 && preparing.get(key) === task) {
      preparing.delete(key);
      task.controller.abort();
    }
  }
}

export async function bundledOfficeLaunch(
  request: Request,
  cwd: string,
  signal?: AbortSignal,
  home = process.env.CODEX_HOME || join(homedir(), ".codex"),
) {
  const current = runtime;
  if (!current) return;
  const [configResult, catalog] = await Promise.all([
    request("config/read", { cwd, includeLayers: false }),
    request("plugin/list", { cwds: [cwd], marketplaceKinds: ["local"] }),
  ]);
  const config = record(record(configResult)?.config);
  const localCatalog = record(catalog);
  const marketplaces = record(config?.marketplaces);
  const configured = record(config?.plugins);
  const policy = record(configured?._default);
  if (
    !config ||
    !Array.isArray(localCatalog?.marketplaces) ||
    record(config?.features)?.plugins === false ||
    policy?.enabled === false
  )
    return;

  const markets: unknown[] = localCatalog.marketplaces;
  const market = markets.map(record).find((row) => row?.name === primary);
  const inventory: unknown[] | undefined = Array.isArray(market?.plugins)
    ? market.plugins
    : undefined;
  const loadErrors: unknown[] = Array.isArray(localCatalog.marketplaceLoadErrors)
    ? localCatalog.marketplaceLoadErrors
    : [];
  if (
    (marketplaces?.[primary] && !inventory) ||
    loadErrors.some((error) =>
      [record(error)?.marketplaceName, record(error)?.message, record(error)?.path].some(
        (value) => typeof value === "string" && value.includes(primary),
      ),
    )
  )
    return;
  const existingMarketplace = record(marketplaces?.[marketplace]);
  if (
    existingMarketplace &&
    (existingMarketplace.source_type !== "local" ||
      typeof existingMarketplace.source !== "string" ||
      relative(current.payload, existingMarketplace.source))
  )
    return;

  signal?.throwIfAborted();
  if (!isAbsolute(home) || !(await exists(home))?.isDirectory()) return;
  const codexHome = await realpath(home);
  const enabled = await Promise.all(
    plugins.map(async ({ name, official }) => {
      const officialId = `${official}@${primary}`;
      const id = `${name}@${marketplace}`;
      const officialConfig = record(configured?.[officialId]);
      const row = inventory?.map(record).find((entry) => entry?.id === officialId);
      if (
        officialConfig?.enabled === false ||
        officialConfig?.remote_plugin_id ||
        officialConfig?.auto_provision ||
        row?.installed === true ||
        (row && (row.availability !== "AVAILABLE" || row.installPolicy === "NOT_AVAILABLE")) ||
        record(configured?.[id])?.enabled === false ||
        (await exists(join(codexHome, "plugins", "cache", primary, official)))
      )
        return;

      signal?.throwIfAborted();
      const cache = await ownDirectory(await ownDirectory(codexHome, "plugins"), "cache");
      const key = join(cache, marketplace, name);
      let task = staging.get(key);
      if (!task) {
        task = stagePlugin(cache, current.payload, name).finally(() => {
          staging.delete(key);
        });
        staging.set(key, task);
      }
      if (await task) return { id, configured: record(configured?.[id])?.enabled === true };
    }),
  );
  const selected = enabled.filter((value) => value !== undefined);
  if (!selected.length) return;
  const defaults = selected
    .filter(({ configured }) => !configured)
    .map(({ id }) => `${JSON.stringify(id)}={enabled=true}`);
  return {
    args: [
      "-c",
      `marketplaces.${marketplace}.source_type="local"`,
      "-c",
      `marketplaces.${marketplace}.source=${JSON.stringify(current.payload)}`,
      ...(defaults.length ? ["-c", `plugins={${defaults.join(",")}}`] : []),
    ],
    env: {
      CODEXBUN_OFFICE_ENTRY: join(current.payload, "office.js"),
      CODEXBUN_OFFICE_BUN: current.bun,
    },
  };
}
