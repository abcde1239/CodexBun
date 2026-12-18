import { randomUUID } from "node:crypto";
import { lstat, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { openAppServer } from "../../codex/client/appServer.ts";
import { hasBundledOfficeRuntime } from "../../codex/resources/bundledOffice.ts";
import { asRecord } from "../../codex/turns/planMode.ts";
import { withResourceWrite } from "../../workspace/resources/resourceManagement.ts";
import { acquireEnvironmentLock } from "../../platform/storage/fileLease.ts";
import { applyInstallerCuaDriver } from "../../platform/windows/cua/cuaDriverRuntime.ts";
import { applyInstallerCloudflared } from "./installerCloudflared.ts";
import type { InstallerComponentAction } from "../../platform/windows/installerInventoryTypes.ts";

const pluginIds = {
  word: "documents@openai-primary-runtime",
  excel: "spreadsheets@openai-primary-runtime",
  ppt: "presentations@openai-primary-runtime",
  pdf: "pdf@openai-primary-runtime",
} as const;
type PluginComponent = keyof typeof pluginIds;
const titles = {
  "cua-driver": "cua-driver",
  cloudflared: "cloudflared",
  word: "Word",
  excel: "Excel",
  ppt: "PowerPoint",
  pdf: "PDF",
} satisfies Record<PluginComponent | "cua-driver" | "cloudflared", string>;
type Component = keyof typeof titles;
const labels = {
  bundled: "已随应用内置",
  installed: "已准备",
  updated: "已更新",
  existing: "已安装",
  disabled: "已保留停用设置",
  unavailable: "暂不可用",
  failed: "安装失败",
  interrupted: "安装中断",
};
type Outcome = keyof typeof labels;
type Outcomes = Partial<Record<Component, Outcome>>;
type Receipt = { requestId: string; outcomes: Outcomes; reported: boolean };
type Request = Awaited<ReturnType<typeof openAppServer>>["request"];
const maxFileBytes = 4096;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const isComponent = (value: unknown): value is Component =>
  typeof value === "string" && Object.hasOwn(titles, value);
type Choice = { id: Component; action: InstallerComponentAction };
const isVersion = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9][0-9A-Za-z.+-]{0,47}$/.test(value);

async function readJson(file: string): Promise<unknown> {
  const stat = await lstat(file).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFileBytes)
    throw new Error("安装请求文件无效。");
  const handle = await open(file, "r");
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.ino !== stat.ino ||
      opened.dev !== stat.dev ||
      opened.nlink !== 1
    )
      throw new Error("安装请求文件已更改。");
    const buffer = Buffer.alloc(maxFileBytes + 1);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead !== stat.size) throw new Error("安装请求文件已更改。");
    return JSON.parse(buffer.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, ""));
  } finally {
    await handle.close();
  }
}

function readSelection(value: unknown) {
  const row = asRecord(value);
  if (
    !row ||
    Object.keys(row).length !== 3 ||
    (row.version !== 1 && row.version !== 2) ||
    typeof row.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(row.requestId) ||
    !Array.isArray(row.components) ||
    row.components.length > Object.keys(titles).length + 1
  )
    return;
  const choices: Choice[] = [];
  for (const value of row.components) {
    // Ignore retired components in requests left by an earlier installer.
    if ((row.version === 1 ? value : asRecord(value)?.id) === "windows-desktop") continue;
    if (row.version === 1) {
      if (!isComponent(value) || value === "cloudflared") return;
      if (!choices.some(({ id }) => id === value))
        choices.push({ id: value, action: { action: "install" } });
      continue;
    }
    const item = asRecord(value);
    const id = item?.id;
    if (
      !item ||
      (id !== "cua-driver" && id !== "cloudflared" && id !== "pdf") ||
      choices.some((choice) => choice.id === id)
    )
      return;
    const { action, targetVersion, fromVersion } = item;
    if (action === "install" && Object.keys(item).length === 2) {
      choices.push({ id, action: { action } });
    } else if (
      action === "update" &&
      Object.keys(item).length === 4 &&
      isVersion(targetVersion) &&
      isVersion(fromVersion)
    ) {
      choices.push({ id, action: { action, fromVersion, targetVersion } });
    } else if (
      action === "repair" &&
      isVersion(targetVersion) &&
      Object.keys(item).length === (fromVersion === undefined ? 3 : 4) &&
      (fromVersion === undefined || isVersion(fromVersion))
    ) {
      choices.push({ id, action: { action, targetVersion, fromVersion } });
    } else return;
  }
  return { requestId: row.requestId, choices };
}

async function readReceipt(file: string, requestId: string): Promise<Receipt> {
  const value = await readJson(file);
  const row = asRecord(value);
  const outcomes = asRecord(row?.outcomes);
  if (
    value !== undefined &&
    (typeof row?.requestId !== "string" ||
      typeof row.reported !== "boolean" ||
      !outcomes ||
      !Object.entries(outcomes).every(
        ([name, status]) =>
          isComponent(name) && typeof status === "string" && Object.hasOwn(labels, status),
      ))
  )
    throw new Error("组件安装记录无效。");
  if (row?.requestId === requestId) return row as Receipt;
  return { requestId, outcomes: {}, reported: false };
}

async function writeReceipt(file: string, receipt: Receipt) {
  const temporary = file + "." + randomUUID() + ".tmp";
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(receipt));
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function summarize(components: Component[], receipt: Receipt) {
  const groups = new Map<Outcome, string[]>();
  for (const component of components) {
    const outcome = receipt.outcomes[component] ?? "interrupted";
    const group = groups.get(outcome) ?? [];
    group.push(titles[component]);
    groups.set(outcome, group);
  }
  const lines = [...groups].map(([outcome, names]) => labels[outcome] + " · " + names.join("、"));
  const canRetry = (component: Component) => {
    const outcome = receipt.outcomes[component];
    return outcome === "unavailable" || outcome === "failed" || outcome === "interrupted";
  };
  if (components.includes("cua-driver") && canRetry("cua-driver"))
    lines.push("可在「设置 → 电脑操控」启用 @Computer 电脑任务时重试。");
  if (components.includes("cloudflared") && canRetry("cloudflared"))
    lines.push("请核对 cloudflared 的版本、安装来源或自定义路径；现有安装已保留。");
  if (
    components.some(
      (component) =>
        component !== "cua-driver" && component !== "cloudflared" && canRetry(component),
    )
  )
    lines.push("可在「插件市场」中重新查找并安装插件。");
  return lines.join("\n");
}

function catalogEntries(value: unknown, id: string) {
  const catalog = asRecord(value);
  if (!Array.isArray(catalog?.marketplaces)) throw new Error("插件目录暂不可用。");
  return catalog.marketplaces.flatMap((entry: unknown) => {
    const market = asRecord(entry);
    if (typeof market?.name !== "string" || !Array.isArray(market.plugins)) return [];
    return market.plugins.flatMap((entry: unknown) => {
      const plugin = asRecord(entry);
      if (plugin?.id !== id || plugin.name !== id.split("@")[0]) return [];
      return [{ market, plugin }];
    });
  });
}

async function installCatalogPlugin(
  component: PluginComponent,
  request: Request,
  inventory: unknown,
  marketCatalog: () => Promise<unknown>,
  signal: AbortSignal,
): Promise<Outcome> {
  const id = pluginIds[component];
  const installed = catalogEntries(inventory, id);
  const existing = installed.filter(({ plugin }) => plugin.installed === true);
  if (existing.length)
    return existing.some(({ plugin }) => plugin.enabled === false) ? "disabled" : "existing";

  // plugin/install enables its target. Protect disabled preferences even if an
  // uninstalled plugin has disappeared from the installed catalog.
  const config = asRecord(await request("config/read", { includeLayers: true }));
  const effective = asRecord(config?.config);
  if (!effective || !Array.isArray(config?.layers)) return "unavailable";
  const configured = [effective, ...config.layers.map((layer) => asRecord(layer)?.config)].map(
    (layer) => asRecord(asRecord(layer)?.plugins)?.[id],
  );
  if (
    asRecord(effective.features)?.plugins === false ||
    configured.some((entry) => asRecord(entry)?.enabled === false)
  )
    return "disabled";

  const rows = catalogEntries(await marketCatalog(), id);
  if (rows.length > 1) return "unavailable";
  const row = rows[0];
  if (row?.plugin.installed === true) return row.plugin.enabled === false ? "disabled" : "existing";
  if (configured.some((entry) => entry !== undefined)) return "unavailable";

  if (
    row &&
    (row.plugin.installed !== false ||
      row.plugin.availability !== "AVAILABLE" ||
      !["AVAILABLE", "INSTALLED_BY_DEFAULT"].includes(String(row.plugin.installPolicy)) ||
      row.plugin.mustShowInstallationInterstitial === true)
  )
    return "unavailable";

  signal.throwIfAborted();
  if (!row) return "unavailable";
  const { market, plugin } = row;
  const source = asRecord(plugin.source)?.type;
  // Codex reserves this marketplace name for its managed primary runtime.
  if (
    market.name === "openai-primary-runtime" &&
    typeof market.path === "string" &&
    isAbsolute(market.path) &&
    source === "local"
  ) {
    await request("plugin/install", { marketplacePath: market.path, pluginName: plugin.name });
  } else if (
    market.path === null &&
    source === "remote" &&
    (component !== "pdf" || market.name === "openai-primary-runtime") &&
    !plugin.shareContext &&
    /^[A-Za-z0-9_-]{1,128}$/.test(String(market.name)) &&
    typeof plugin.remotePluginId === "string" &&
    /^[A-Za-z0-9_~-]{1,256}$/.test(plugin.remotePluginId)
  ) {
    await request("plugin/install", {
      remoteMarketplaceName: market.name,
      pluginName: plugin.remotePluginId,
    });
  } else return "unavailable";
  return "installed";
}

export async function provisionInstallerComponents(options: {
  localAppData: string | undefined;
  userData: string;
  binary?: string;
  signal: AbortSignal;
  report: (body: string, pluginsInstalled: boolean) => void;
}) {
  const { localAppData, userData, binary, signal, report } = options;
  if (!localAppData || !isAbsolute(localAppData) || signal.aborted) return;
  const directory = join(localAppData, "CodexBun", "Installer");
  const pending = join(directory, "pending-components.json");
  const receiptFile = join(directory, "component-receipt.json");
  const entry = await lstat(directory).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!entry?.isDirectory() || entry.isSymbolicLink()) return;
  const lockFile = join(directory, "component-processing.lock");
  const lock = await lstat(lockFile).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (lock && (!lock.isFile() || lock.nlink !== 1 || lock.size !== 0)) return;
  const release = await acquireEnvironmentLock(lockFile).catch(() => undefined);
  if (!release) return;
  try {
    const selection = readSelection(await readJson(pending));
    if (!selection?.choices.length || signal.aborted) return;
    const selectedPlan = JSON.stringify(selection);
    const { requestId, choices } = selection;
    const components = choices.map(({ id }) => id);
    const receipt = await readReceipt(receiptFile, requestId);
    if (receipt.reported) return;
    const remaining = choices.filter(({ id }) => !receipt.outcomes[id]);
    let pluginsInstalled = false;
    async function attempt(component: Component, action: () => Promise<Outcome>) {
      if (signal.aborted) return;
      const current = readSelection(await readJson(pending));
      if (JSON.stringify(current) !== selectedPlan) return;
      // Journal before dispatch. An unknown outcome is never replayed automatically.
      receipt.outcomes[component] = "interrupted";
      await writeReceipt(receiptFile, receipt);
      const latest = readSelection(await readJson(pending));
      if (signal.aborted || JSON.stringify(latest) !== selectedPlan) {
        delete receipt.outcomes[component];
        await writeReceipt(receiptFile, receipt);
        return;
      }
      try {
        receipt.outcomes[component] = await action();
      } catch {
        if (signal.aborted) return;
        receipt.outcomes[component] = "failed";
      }
      await writeReceipt(receiptFile, receipt);
      pluginsInstalled ||=
        component !== "cua-driver" &&
        component !== "cloudflared" &&
        (receipt.outcomes[component] === "installed" || receipt.outcomes[component] === "updated");
    }
    for (const { id, action } of remaining) {
      if (id === "cua-driver")
        await attempt(id, () =>
          applyInstallerCuaDriver(action, { userData, signal, offline: false }),
        );
      if (id === "cloudflared")
        await attempt(id, () =>
          applyInstallerCloudflared(action, { userData, signal, offline: false }),
        );
    }
    const plugins = remaining.filter(
      (choice): choice is Choice & { id: PluginComponent } =>
        choice.id !== "cua-driver" && choice.id !== "cloudflared",
    );
    if (plugins.length && !signal.aborted) {
      // Honor the same app-process write exclusion as Settings.
      let entered = false;
      await withResourceWrite(async () => {
        entered = true;
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(360_000)]);
        let server: Promise<Awaited<ReturnType<typeof openAppServer>>> | undefined;
        let inventory: Promise<unknown> | undefined;
        let catalog: Promise<unknown> | undefined;
        try {
          for (const { id: plugin, action } of plugins)
            await attempt(plugin, async () => {
              if (plugin === "pdf" && action.action !== "install") return "unavailable";
              if (
                (plugin === "word" || plugin === "excel" || plugin === "ppt") &&
                (await hasBundledOfficeRuntime())
              )
                return "bundled";
              const { request } = await (server ??= openAppServer({
                workspace: homedir(),
                binary,
                signal: timeout,
                onNotification() {},
                onDisconnect() {},
              }));
              const installed = await (inventory ??= request("plugin/installed", {
                installSuggestionPluginNames: [],
              }));
              return installCatalogPlugin(
                plugin,
                request,
                installed,
                () =>
                  (catalog ??= request("plugin/list", {
                    marketplaceKinds: ["local", "vertical"],
                  }).catch(() => {
                    timeout.throwIfAborted();
                    return request("plugin/list", { marketplaceKinds: ["local"] });
                  })),
                timeout,
              );
            });
        } finally {
          const opened = await server?.catch(() => undefined);
          await opened?.close();
        }
      }).catch(async (error: unknown) => {
        if (entered) throw error;
        for (const { id } of plugins) await attempt(id, async () => "unavailable");
      });
    }
    if (signal.aborted) return;
    if (!Object.keys(receipt.outcomes).length) return;
    receipt.reported = true;
    await writeReceipt(receiptFile, receipt);
    if (signal.aborted) {
      receipt.reported = false;
      await writeReceipt(receiptFile, receipt);
      return;
    }
    report(summarize(components, receipt), pluginsInstalled);
  } finally {
    await release();
  }
}
