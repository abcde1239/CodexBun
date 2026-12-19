import { createHash } from "node:crypto";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  ManagedCatalog,
  ManagedCatalogEntry,
  ResourceAction,
  ResourceChange,
  ResourceView,
} from "@shared/resources/resourceManagement.ts";
import { builtinPlugins } from "@shared/resources/builtinPlugins.ts";
import { desktopManagementCatalog } from "./desktopManagementTools.ts";
import { openAppServer } from "../../codex/client/appServer.ts";
import { asRecord } from "../../codex/turns/planMode.ts";
import { readResourcePresentation } from "../../codex/resources/composerResourceIcon.ts";
import { pluginMentionPath } from "../../codex/resources/pluginMention.ts";
import { readMcpToolSettings } from "../../codex/resources/mcpToolSettings.ts";
import { unsupportedGuiResource } from "../../../shared/computer/computerUse.ts";

import {
  readPluginBrowse,
  readPluginExamplePrompts,
} from "../../codex/resources/resourceBrowse.ts";

type Candidate = ManagedCatalogEntry & {
  apply?: (action: ResourceAction) => Promise<void>;
  verifyToggle?: (enabled: boolean) => Promise<void>;
  applyMarketplace?: (action: "update" | "remove") => Promise<void>;
  browse?: (skill?: string) => ReturnType<typeof readPluginBrowse>;
};
const key = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 512) : "");
const pluginRemoteId = (id: unknown) =>
  typeof id === "string" && /^[a-zA-Z0-9_~-]+$/.test(id) ? id : undefined;
const invalid = () => new Error("资源已变化，请刷新后重试。");
const marketplaceName = /^[a-z0-9_-]{1,128}$/i;
const manifestPaths = new Set([
  [".agents", "plugins", "marketplace.json"].join(sep),
  [".agents", "plugins", "api_marketplace.json"].join(sep),
  [".claude-plugin", "marketplace.json"].join(sep),
  [".cursor-plugin", "marketplace.json"].join(sep),
]);
type Request = Awaited<ReturnType<typeof openAppServer>>["request"];

function marketplaceIdentity(value: unknown) {
  const row = asRecord(value);
  const source = row?.source;
  const type = row?.source_type;
  const ref = row?.ref ?? null;
  const sparsePaths = row?.sparse_paths ?? null;
  if (
    (type !== "local" && type !== "git") ||
    typeof source !== "string" ||
    !source.trim() ||
    source.length > 4096 ||
    /\p{Cc}/u.test(source) ||
    (type === "local" && !isAbsolute(source)) ||
    (ref !== null && (typeof ref !== "string" || /\p{Cc}/u.test(ref))) ||
    (sparsePaths !== null &&
      (!Array.isArray(sparsePaths) ||
        !sparsePaths.every((path) => typeof path === "string" && !/\p{Cc}/u.test(path))))
  )
    return;
  return { type, source, ref, sparsePaths } as const;
}

function marketplaceSourceLabel(source: string, type: "local" | "git") {
  if (type === "local") return source;
  const url = URL.canParse(source) ? new URL(source) : null;
  if (!url || !url.host) return source.split(/[?#]/, 1)[0]!;
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
}

async function readMarketplaceSources(request: Request, signal: AbortSignal) {
  const [reply, catalog] = await Promise.all([
    request("config/read", { includeLayers: true }),
    request("plugin/list", { marketplaceKinds: ["local"] }).catch(() => {
      signal.throwIfAborted();
      return undefined;
    }),
  ]);
  signal.throwIfAborted();
  const config = asRecord(reply?.config);
  const configured = asRecord(config?.marketplaces);
  if (!config || (config.marketplaces != null && !configured)) throw invalid();
  const codexHome = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
  const configFile = join(codexHome, "config.toml");
  const layers = Array.isArray(reply?.layers) ? reply.layers : [];
  const layersValid =
    Array.isArray(reply?.layers) &&
    layers.every(
      (layer) =>
        asRecord(layer?.name) &&
        asRecord(layer?.config) &&
        (layer.config.marketplaces == null || asRecord(layer.config.marketplaces)),
    );
  const markets = Array.isArray(catalog?.marketplaces) ? catalog.marketplaces : [];
  const errors = Array.isArray(catalog?.marketplaceLoadErrors)
    ? catalog.marketplaceLoadErrors
    : undefined;
  let partial = !layersValid || !Array.isArray(catalog?.marketplaces) || errors?.length !== 0;
  const entries: Candidate[] = [];
  for (const [name, value] of Object.entries(configured ?? {})) {
    const identity = marketplaceIdentity(value);
    if (!marketplaceName.test(name) || !identity) {
      partial = true;
      continue;
    }
    const root =
      identity.type === "local" ? identity.source : join(codexHome, ".tmp", "marketplaces", name);
    const matchesRoot = (path: unknown) =>
      typeof path === "string" && isAbsolute(path) && manifestPaths.has(relative(root, path));
    const named = markets.filter((market) => market?.name === name);
    const matches = named.filter((market) => matchesRoot(market.path));
    const plugins = matches.length === 1 ? matches[0]?.plugins : undefined;
    let count: number | undefined;
    if (
      Array.isArray(catalog?.marketplaces) &&
      errors?.every(
        (error) =>
          typeof error?.marketplacePath === "string" &&
          isAbsolute(error.marketplacePath) &&
          !matchesRoot(error.marketplacePath),
      )
    ) {
      // The engine omits sources with no visible plugins.
      if (named.length === 0 && errors.length === 0) count = 0;
      else if (
        Array.isArray(plugins) &&
        plugins.every(
          (plugin) =>
            typeof plugin?.name === "string" &&
            plugin.id === plugin.name + "@" + name &&
            pluginMentionPath(plugin.id),
        ) &&
        new Set(plugins.map((plugin) => plugin.id)).size === plugins.length
      )
        count = plugins.length;
    }
    partial ||= count === undefined;
    const sources = layers.filter(
      (layer) =>
        !layer?.disabledReason &&
        Object.keys(asRecord(layer?.config?.marketplaces) ?? {}).some(
          (candidate) => candidate.toLowerCase() === name.toLowerCase(),
        ),
    );
    const layer = sources.length === 1 ? sources[0] : undefined;
    const canRemove =
      layersValid &&
      layer?.name?.type === "user" &&
      layer.name.profile == null &&
      typeof layer.name.file === "string" &&
      isAbsolute(layer.name.file) &&
      relative(configFile, layer.name.file) === "" &&
      JSON.stringify(marketplaceIdentity(asRecord(layer.config.marketplaces)?.[name])) ===
        JSON.stringify(identity);
    const canUpdate = identity.type === "git";
    entries.push({
      key: key("marketplace", configFile, name, identity),
      title: name,
      kind: "marketplace",
      owner: "engine",
      sourceType: identity.type === "local" ? "local-marketplace" : "git-marketplace",
      availability: count === undefined ? "unknown" : "available",
      enabled: true,
      source: marketplaceSourceLabel(identity.source, identity.type),
      description: "",
      state: "enabled",
      ...(count !== undefined && { pluginCount: count }),
      ...(canUpdate && { canUpdate: true }),
      ...(canRemove && { canRemove: true }),
      async applyMarketplace(action) {
        signal.throwIfAborted();
        if (action === "update" && canUpdate) {
          const result = asRecord(await request("marketplace/upgrade", { marketplaceName: name }));
          if (
            !Array.isArray(result?.errors) ||
            result.errors.length ||
            !Array.isArray(result.selectedMarketplaces) ||
            result.selectedMarketplaces.length !== 1 ||
            result.selectedMarketplaces[0] !== name
          )
            throw invalid();
        } else if (action === "remove" && canRemove) {
          const result = asRecord(await request("marketplace/remove", { marketplaceName: name }));
          if (result?.marketplaceName !== name) throw invalid();
        } else throw invalid();
      },
    });
  }
  return { entries, partial };
}
const publicMarkets = new Set([
  "openai-bundled",
  "openai-curated",
  "openai-curated-remote",
  "openai-primary-runtime",
  "codexbun-local",
  "codexbun-office",
  "vertical",
]);
let writing = false;
let verifiedToggleClosing: Promise<unknown> | undefined;
let toggleWaiting = false;
const writeBusy = () => new Error("正在更改资源，请稍后再试。");

export async function withResourceWrite<T>(action: () => Promise<T>) {
  if (writing || toggleWaiting) throw writeBusy();
  writing = true;
  try {
    return await action();
  } finally {
    writing = false;
  }
}

async function withPluginToggle<T>(lifetime: AbortSignal, action: () => Promise<T>) {
  const closing = verifiedToggleClosing;
  if (closing) {
    if (toggleWaiting) throw writeBusy();
    toggleWaiting = true;
    const bound = AbortSignal.any([lifetime, AbortSignal.timeout(5_000)]);
    let abort: () => void = () => {};
    try {
      bound.throwIfAborted();
      await Promise.race([
        closing,
        new Promise<never>((_, reject) => {
          abort = () => reject(writeBusy());
          bound.addEventListener("abort", abort, { once: true });
        }),
      ]);
    } finally {
      bound.removeEventListener("abort", abort);
      toggleWaiting = false;
    }
  }
  lifetime.throwIfAborted();
  return withResourceWrite(action);
}

export function hostToolPreferences(dataDir: string) {
  const directory = join(dataDir, "disabled-host-tools");
  function file(name: string) {
    if (!desktopManagementCatalog.some((tool) => tool.name === name)) throw invalid();
    return join(directory, name);
  }
  return {
    enabled: (name: string) => !statSync(file(name), { throwIfNoEntry: false }),
    set(name: string, enabled: boolean) {
      if (enabled) rmSync(file(name), { force: true });
      else {
        mkdirSync(directory, { recursive: true });
        writeFileSync(file(name), "");
      }
    },
  };
}

export function resourceManager(
  dataDir: string,
  project: () => string | undefined,
  lifetime: AbortSignal,
  binary?: string,
) {
  const hostTools = hostToolPreferences(dataDir);
  const reads = new Set<Promise<void>>();
  const toggles = new Set<Promise<void>>();
  function connect(signal: AbortSignal, readOnly = false) {
    return openAppServer({
      workspace: homedir(),
      ...(readOnly && { purpose: "plugin-browse" as const }),
      binary,
      signal,
      onNotification() {},
      onDisconnect() {},
    });
  }
  async function run<T>(
    group: ResourceView,
    timeout: number,
    action: (entries: Candidate[], partial: boolean) => Promise<T>,
    options: {
      presentation?: boolean;
      refresh?: boolean;
      readOnly?: boolean;
      acknowledgeToggle?: () => void;
    } = {},
  ) {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(timeout)]);
    signal.throwIfAborted();
    if (group === "tools")
      return action(
        desktopManagementCatalog.map((tool) => ({
          key: key("host", tool.name),
          title: tool.title,
          description: tool.name,
          source: "CodexBun",
          kind: "host-tool",
          owner: "host",
          sourceType: "host-registry",
          // Registration and operation rights depend on the active turn.
          availability: "unknown",
          enabled: hostTools.enabled(tool.name),
          state: hostTools.enabled(tool.name) ? "enabled" : "disabled",
          apply: async (operation) => hostTools.set(tool.name, operation === "enable"),
        })),
        false,
      );
    const cwd = project() ?? homedir();
    // Marketplace/config installation is a user operation. Only skill discovery
    // needs the currently selected project context.
    const server = await connect(signal, options.readOnly);
    const request = server.request;
    const entries: Candidate[] = [];
    let partial = false;
    let verified = false;
    async function write(path: string, enabled: boolean, verifyReceipt = false) {
      const reply = asRecord(
        await request("config/value/write", {
          keyPath: path,
          value: enabled,
          mergeStrategy: "upsert",
        }),
      );
      if (
        reply?.status !== "ok" ||
        (verifyReceipt &&
          (!Object.hasOwn(reply, "status") ||
            !Object.hasOwn(reply, "version") ||
            typeof reply.version !== "string" ||
            !reply.version.trim() ||
            !Object.hasOwn(reply, "filePath") ||
            typeof reply.filePath !== "string" ||
            !isAbsolute(reply.filePath) ||
            reply.overriddenMetadata != null))
      )
        throw new Error("配置未生效，请检查更高优先级的设置。");
    }
    try {
      if (group === "marketplaces") {
        const sources = await readMarketplaceSources(request, signal);
        return await action(sources.entries, sources.partial);
      } else if (group === "plugins" || group === "market") {
        const readInstalledPlugins = () =>
          request("plugin/installed", { installSuggestionPluginNames: [] });
        const catalog =
          group === "plugins"
            ? await readInstalledPlugins()
            : await request("plugin/list", {
                forceRefetch: options.refresh === true,
                marketplaceKinds: [
                  "local",
                  "vertical",
                  "workspace-directory",
                  "shared-with-me",
                  "created-by-me-remote",
                ],
              }).catch((error) => {
                if (signal.aborted) throw error;
                partial = true;
                return request("plugin/list", { marketplaceKinds: ["local"] });
              });
        if (!Array.isArray(catalog?.marketplaces)) throw invalid();
        partial ||=
          Array.isArray(catalog.marketplaceLoadErrors) && catalog.marketplaceLoadErrors.length > 0;
        // Some engine writes address only the plugin ID or marketplace name. A
        // display key cannot disambiguate those writes, even if it distinguishes the rows.
        const pluginCounts = new Map<string, number>();
        const remoteIdCounts = new Map<string, number>();
        const marketCounts = new Map<string, number>();
        for (const market of catalog.marketplaces) {
          if (typeof market?.name !== "string" || !Array.isArray(market.plugins)) throw invalid();
          if (market.path != null) {
            const name = market.name.toLowerCase();
            marketCounts.set(name, (marketCounts.get(name) ?? 0) + 1);
          }
          for (const plugin of market.plugins) {
            if (typeof plugin?.id !== "string") continue;
            const id = plugin.id;
            pluginCounts.set(id, (pluginCounts.get(id) ?? 0) + 1);
            const remoteId =
              market.path == null ? pluginRemoteId(plugin.remotePluginId) : undefined;
            if (remoteId) remoteIdCounts.set(remoteId, (remoteIdCounts.get(remoteId) ?? 0) + 1);
          }
        }
        let iconBudget = 1024 * 1024;
        for (const market of catalog.marketplaces) {
          if (typeof market?.name !== "string" || !Array.isArray(market.plugins)) throw invalid();
          const remote = market.path == null;
          for (const p of market.plugins) {
            if (
              typeof p?.id !== "string" ||
              (remote ? p.id.split("@")[0] !== p.name : p.id !== p.name + "@" + market.name) ||
              !pluginMentionPath(p.id)
            )
              continue;
            if (unsupportedGuiResource(p.id) || (group === "plugins" && !p.installed)) continue;
            const remoteId = pluginRemoteId(p.remotePluginId);
            const ambiguous =
              (pluginCounts.get(p.id) ?? 0) > 1 ||
              (remote && !!remoteId && (remoteIdCounts.get(remoteId) ?? 0) > 1);
            const curated = ambiguous
              ? undefined
              : builtinPlugins.find((row) => row.ids.some((id) => id === p.id));
            const state =
              ambiguous ||
              (remote && !remoteId) ||
              p.availability !== "AVAILABLE" ||
              (!p.installed &&
                (p.installPolicy === "NOT_AVAILABLE" ||
                  p.mustShowInstallationInterstitial === true))
                ? "blocked"
                : !p.installed
                  ? "available"
                  : p.enabled
                    ? "enabled"
                    : "disabled";
            const presentation =
              options.presentation && iconBudget > 0
                ? await readResourcePresentation({ kind: "plugins", path: "plugin://" + p.id }, p)
                : undefined;
            const icon = presentation?.icon;
            const publisher = text(p.interface?.developerName).trim();
            const starterPrompt =
              p.installed && state === "enabled"
                ? readPluginExamplePrompts(p.interface?.defaultPrompt)[0]
                : undefined;
            if (icon) iconBudget -= icon.length;
            const target = key("plugin", p.id, market.name, market.path, p.source, remoteId);
            async function verifyInstalled(expectedEnabled?: boolean) {
              const confirmed = await readInstalledPlugins();
              if (!Array.isArray(confirmed?.marketplaces)) throw invalid();
              const matches = [];
              for (const source of confirmed.marketplaces) {
                if (typeof source?.name !== "string" || !Array.isArray(source.plugins))
                  throw invalid();
                for (const plugin of source.plugins) {
                  const installedRemoteId = pluginRemoteId(plugin?.remotePluginId);
                  if (
                    plugin?.id !== p.id &&
                    !(remoteId && source.path == null && installedRemoteId === remoteId)
                  )
                    continue;
                  const identity = key(
                    "plugin",
                    plugin.id,
                    source.name,
                    source.path,
                    plugin.source,
                    installedRemoteId,
                  );
                  matches.push({ plugin, identity });
                }
              }
              if (
                (confirmed.marketplaceLoadErrors !== undefined &&
                  (!Array.isArray(confirmed.marketplaceLoadErrors) ||
                    confirmed.marketplaceLoadErrors.length > 0)) ||
                matches.length !== 1 ||
                matches[0]?.identity !== target ||
                matches[0].plugin.name !== p.name ||
                matches[0].plugin.installed !== true ||
                matches[0].plugin.availability !== "AVAILABLE" ||
                (expectedEnabled !== undefined && matches[0].plugin.enabled !== expectedEnabled)
              )
                throw invalid();
              signal.throwIfAborted();
            }
            entries.push({
              key: target,
              kind: "plugin",
              owner: "engine",
              sourceType: remote ? "remote-marketplace" : "local-marketplace",
              availability:
                p.availability === "AVAILABLE"
                  ? "available"
                  : p.availability === "DISABLED_BY_ADMIN"
                    ? "blocked"
                    : "unknown",
              ...(typeof p.enabled === "boolean" && { enabled: p.enabled }),
              ...(curated && { featured: true as const }),
              origin:
                remote && market.name === "created-by-me-remote"
                  ? "personal"
                  : publicMarkets.has(market.name)
                    ? "public"
                    : "local",
              category: text(p.interface?.category) || "其他插件",
              installed: p.installed === true,
              ...(p.installed &&
                state === "enabled" &&
                (remote || marketCounts.get(market.name.toLowerCase()) === 1) &&
                p.installPolicy !== "NOT_AVAILABLE" &&
                !p.mustShowInstallationInterstitial && { canUpdate: true as const }),
              ...(icon && iconBudget >= 0 && { icon }),
              title: curated?.title || text(p.interface?.displayName) || p.name,
              source: p.id,
              description: curated?.detail || text(p.interface?.shortDescription),
              ...(publisher && { publisher }),
              ...(starterPrompt && { starterPrompt }),
              state,
              ...((!remote || remoteId) && {
                canBrowse: true as const,
                browse: (skill?: string) =>
                  readPluginBrowse(
                    request,
                    {
                      id: p.id,
                      name: p.name,
                      market: market.name,
                      path: market.path ?? null,
                      remoteId,
                    },
                    skill,
                  ),
              }),
              apply: async (action) => {
                if (action === "install" || action === "update") {
                  if (action === "update" && !remote) {
                    const result = asRecord(
                      await request("marketplace/upgrade", { marketplaceName: market.name }),
                    );
                    if (!Array.isArray(result?.errors) || result.errors.length) throw invalid();
                  }
                  const source = market.path
                    ? { marketplacePath: market.path }
                    : { remoteMarketplaceName: market.name };
                  await request("plugin/install", {
                    ...source,
                    pluginName: remote ? remoteId : p.name,
                  });
                  return;
                }
                // Market and Installed need not show the same sources. Before a write
                // addressed only by ID, verify the current installed owner and uniqueness.
                if (group === "market") {
                  await verifyInstalled(action === "uninstall" ? undefined : action === "disable");
                } else if (partial) throw invalid();
                if (action === "uninstall") {
                  await request("plugin/uninstall", { pluginId: remote ? remoteId : p.id });
                } else {
                  await write(
                    "plugins." + JSON.stringify(p.id) + ".enabled",
                    action === "enable",
                    Boolean(options.acknowledgeToggle),
                  );
                }
              },
              verifyToggle:
                p.installed === true && typeof p.enabled === "boolean"
                  ? verifyInstalled
                  : undefined,
            });
          }
        }
      } else if (group === "skills") {
        // Listing can reuse the engine's index. Writes always rediscover the current skill.
        const forceReload = options.refresh === true || !options.presentation;
        const result = await request("skills/list", { cwds: [cwd], forceReload });
        if (
          !Array.isArray(result?.data) ||
          result.data.length !== 1 ||
          result.data[0]?.cwd !== cwd ||
          !Array.isArray(result.data[0].skills)
        )
          throw invalid();
        partial = !!result.data[0].errors?.length;
        for (const skill of result.data[0].skills) {
          if (unsupportedGuiResource(skill?.pluginId) || unsupportedGuiResource(skill?.name))
            continue;
          if (
            typeof skill?.path !== "string" ||
            !isAbsolute(skill.path) ||
            basename(skill.path).toLowerCase() !== "skill.md" ||
            typeof skill.enabled !== "boolean"
          )
            continue;
          entries.push({
            key: key("skill", cwd, skill.path),
            title: text(skill.name),
            description: text(skill.description),
            source: text(skill.pluginId) || text(skill.scope),
            kind: "skill",
            owner: "engine",
            sourceType: "discovered",
            ...(text(skill.pluginId) && { provider: text(skill.pluginId) }),
            availability: "available",
            enabled: skill.enabled,
            state: skill.enabled ? "enabled" : "disabled",
            apply: async (action) => {
              if ((project() ?? homedir()) !== cwd) throw invalid();
              const enabled = action === "enable";
              if (
                asRecord(await request("skills/config/write", { path: skill.path, enabled }))
                  ?.effectiveEnabled !== enabled
              )
                throw invalid();
            },
          });
        }
      } else if (group === "mcpTools") {
        const tools = await readMcpToolSettings(request);
        entries.push(...tools.entries);
        partial = tools.partial;
      } else if (group === "mcpServers") {
        const config = asRecord((await request("config/read", { includeLayers: false }))?.config);
        if (!config) throw invalid();
        for (const [name, value] of Object.entries(asRecord(config.mcp_servers) ?? {})) {
          const settings = asRecord(value);
          if (!settings || unsupportedGuiResource(name) || !/^[a-zA-Z0-9_.-]{1,128}$/.test(name))
            continue;
          entries.push({
            key: key("mcp", name, settings.command, settings.url, settings.args),
            title: name,
            description: "控制此 MCP 服务提供的整组工具。",
            source: "Codex MCP 服务",
            kind: "mcp-server",
            owner: "engine",
            sourceType: "configured",
            availability: "unknown",
            enabled: settings.enabled !== false,
            state: settings.enabled === false ? "disabled" : "enabled",
            apply: (action) =>
              write("mcp_servers." + JSON.stringify(name) + ".enabled", action === "enable"),
          });
        }
      } else throw invalid();
      const result = await action(entries, partial);
      verified = Boolean(options.acknowledgeToggle);
      return result;
    } finally {
      const closing = server.close();
      try {
        if (verified) {
          signal.throwIfAborted();
          options.acknowledgeToggle?.();
        }
      } finally {
        await closing;
      }
    }
  }
  // Deliver verified display data while the one-shot server completes its bounded EOF shutdown.
  // Keep the entire operation, including pending connects, owned by the window until it settles.
  function read<T>(
    group: ResourceView,
    timeout: number,
    projectResult: (entries: Candidate[], partial: boolean) => Promise<T>,
    options: { presentation?: boolean; refresh?: boolean; readOnly?: boolean },
  ): Promise<T> {
    const receipt = Promise.withResolvers<T>();
    const completed = run(
      group,
      timeout,
      async (entries, partial) => {
        const result = await projectResult(entries, partial);
        lifetime.throwIfAborted();
        receipt.resolve(result);
      },
      options,
    );
    reads.add(completed);
    void completed.then(
      () => reads.delete(completed),
      (error) => {
        reads.delete(completed);
        receipt.reject(error);
      },
    );
    return receipt.promise;
  }
  async function addMarketplace(change: Extract<ResourceChange, { action: "addMarketplace" }>) {
    const source = typeof change.source === "string" ? change.source.trim() : "";
    if (change.group !== "market" || !source || source.length > 2048 || /\p{Cc}/u.test(source))
      throw invalid();
    const url = URL.canParse(source) ? new URL(source) : null;
    const repository = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/.test(source);
    const gitSsh =
      /^git@[a-z0-9][a-z0-9.-]*:[a-z0-9_][a-z0-9._/-]*$/i.test(source) ||
      (url?.protocol === "ssh:" &&
        url.username === "git" &&
        !url.password &&
        url.pathname.length > 1);
    if (
      !isAbsolute(source) &&
      !repository &&
      !gitSsh &&
      !(url?.protocol === "https:" && !url.username && !url.password)
    )
      throw invalid();
    const { refName, sparsePaths } = change;
    if (
      refName !== undefined &&
      (typeof refName !== "string" ||
        !refName.trim() ||
        refName.startsWith("-") ||
        refName.length > 1024 ||
        /\p{Cc}/u.test(refName))
    )
      throw invalid();
    if (
      sparsePaths !== undefined &&
      (!Array.isArray(sparsePaths) ||
        sparsePaths.length > 256 ||
        sparsePaths.some(
          (path) =>
            typeof path !== "string" ||
            !path.trim() ||
            path.length > 4096 ||
            path.startsWith("-") ||
            /^[a-z]:/i.test(path) ||
            /^[\\/]/.test(path) ||
            path.split(/[\\/]/).includes("..") ||
            /\p{Cc}/u.test(path),
        ))
    )
      throw invalid();
    const server = await connect(AbortSignal.any([lifetime, AbortSignal.timeout(300_000)]));
    try {
      await server.request("marketplace/add", {
        source,
        ...(refName && { refName }),
        ...(sparsePaths?.length && { sparsePaths }),
      });
    } finally {
      await server.close();
    }
  }
  async function changeResource(change: ResourceChange, acknowledge?: () => void) {
    // Keep all resource writes on the existing catalog and mutation path.
    if (change.action === "addMarketplace") {
      await addMarketplace(change);
      return;
    }
    const { group, key: target, action } = change;
    await run(
      group,
      300_000,
      async (entries) => {
        const matches = entries.filter((row) => row.key === target);
        const row = matches[0];
        if (group === "marketplaces") {
          if (
            matches.length !== 1 ||
            !row?.applyMarketplace ||
            !((action === "update" && row.canUpdate) || (action === "remove" && row.canRemove))
          )
            throw invalid();
          await row.applyMarketplace(action);
          return;
        }
        if (
          matches.length !== 1 ||
          !row?.apply ||
          row.state === "blocked" ||
          (!(
            action === "uninstall" &&
            (group === "market" || group === "plugins") &&
            row.installed
          ) &&
            !(action === "update" && row.canUpdate) &&
            action !==
              ({ enabled: "disable", disabled: "enable", available: "install" } as const)[
                row.state
              ])
        )
          throw invalid();
        if (acknowledge && (row.installed !== true || !row.verifyToggle)) throw invalid();
        await row.apply(action);
        if (acknowledge) await row.verifyToggle!(action === "enable");
      },
      { acknowledgeToggle: acknowledge },
    );
  }
  return {
    drainReads: () => Promise.allSettled(reads),
    drainToggles: () => Promise.allSettled(toggles),
    list: ({
      group,
      refresh,
    }: {
      group: ResourceView;
      refresh?: boolean;
    }): Promise<ManagedCatalog> =>
      read(
        group,
        45_000,
        async (entries, partial) => ({
          entries: entries.map(
            ({
              apply: _apply,
              applyMarketplace: _applyMarketplace,
              browse: _browse,
              verifyToggle: _verifyToggle,
              ...entry
            }) => entry,
          ),
          partial,
        }),
        { presentation: true, refresh },
      ),
    browse: ({
      group,
      key: target,
      skill,
    }: {
      group: "market" | "plugins";
      key: string;
      skill?: string;
    }) => {
      if (group !== "market" && group !== "plugins") throw invalid();
      return read(
        group,
        14_000,
        async (entries) => {
          const matches = entries.filter((row) => row.key === target);
          if (matches.length !== 1 || !matches[0]?.browse) throw invalid();
          return matches[0].browse(skill);
        },
        { readOnly: true },
      );
    },
    change(this: void, change: ResourceChange) {
      const toggle =
        (change.group === "market" || change.group === "plugins") &&
        (change.action === "enable" || change.action === "disable");
      if (!toggle) return withResourceWrite(() => changeResource(change));

      const receipt = Promise.withResolvers<void>();
      let acknowledged = false;
      const completed = withPluginToggle(lifetime, () =>
        changeResource(change, () => {
          acknowledged = true;
          verifiedToggleClosing = completed;
          receipt.resolve();
        }),
      );
      toggles.add(completed);
      const finish = () => {
        if (verifiedToggleClosing === completed) verifiedToggleClosing = undefined;
        toggles.delete(completed);
      };
      void completed.then(finish, (error) => {
        finish();
        if (acknowledged) console.warn("Plugin toggle server cleanup failed");
        else receipt.reject(error);
      });
      return receipt.promise;
    },
  };
}
