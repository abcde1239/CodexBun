import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { openAppServer } from "../../codex/client/appServer.ts";
import { createCliPathSetting } from "../../codex/runtime/cliPathSetting.ts";
import { createCliUpdater } from "../../codex/runtime/cliUpdater.ts";
import { asRecord } from "../../codex/turns/planMode.ts";
import type {
  InstallerComponentRow,
  InstallerInventoryOptions,
} from "../../platform/windows/installerInventoryTypes.ts";

const marketName = "openai-primary-runtime";
const pdfId = "pdf@" + marketName;
const stable = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function compareVersions(left: string, right: string) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export async function readInstalledPdfVersion(codexHome: string): Promise<string | undefined> {
  const root = join(codexHome, "plugins", "cache", marketName, "pdf");
  const directory = await opendir(root).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!directory) return;
  const versions: string[] = [];
  let scanned = 0;
  for await (const entry of directory) {
    if (++scanned > 64) return;
    if (entry.isDirectory() && /^[A-Za-z0-9._+-]+$/.test(entry.name)) versions.push(entry.name);
  }
  // Codex prefers "local"; for mixed version schemes require an unambiguous active directory.
  const selected = versions.includes("local")
    ? "local"
    : versions.length === 1
      ? versions[0]
      : versions.every((version) => stable.test(version))
        ? versions.sort(compareVersions).at(-1)
        : undefined;
  if (!selected) return;
  const parent = join(root, selected, ".codex-plugin");
  if (!(await lstat(parent)).isDirectory()) return;
  const manifest = join(parent, "plugin.json");
  const stat = await lstat(manifest);
  const maxBytes = 64 * 1024;
  if (!stat.isFile() || stat.size > maxBytes) return;
  const handle = await open(manifest, "r");
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.ino !== stat.ino || file.dev !== stat.dev) return;
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead !== stat.size) return;
    const plugin = asRecord(
      JSON.parse(buffer.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, "")),
    );
    const version = plugin?.version;
    if (
      plugin?.name === "pdf" &&
      typeof version === "string" &&
      /^[0-9][0-9A-Za-z.+-]{0,47}$/.test(version)
    )
      return version;
  } finally {
    await handle.close();
  }
}

export function inspectPdfCatalog(
  value: unknown,
  installedVersion: string | undefined,
  trustedMarketPaths: string[],
): InstallerComponentRow {
  const unknown: InstallerComponentRow = {
    status: "unknown",
    ...(installedVersion && { installedVersion }),
  };
  const inventory = asRecord(value);
  if (!Array.isArray(inventory?.marketplaces)) return unknown;
  const matches = [];
  for (const entry of inventory.marketplaces) {
    const market = asRecord(entry);
    if (market?.name !== marketName || !Array.isArray(market.plugins)) continue;
    for (const candidate of market.plugins) {
      const plugin = asRecord(candidate);
      if (plugin?.id !== pdfId || plugin.name !== "pdf") continue;
      const path = market.path;
      const source = asRecord(plugin.source);
      if (
        typeof path !== "string" ||
        !isAbsolute(path) ||
        !trustedMarketPaths.some((expected) => relative(expected, path) === "") ||
        source?.type !== "local" ||
        typeof source.path !== "string" ||
        !isAbsolute(source.path) ||
        relative(join(dirname(path), "..", "..", "plugins", "pdf"), source.path) !== "" ||
        typeof plugin.installed !== "boolean"
      )
        return unknown;
      matches.push(plugin);
    }
  }
  if (matches.length !== 1) return unknown;
  const row = matches[0];
  const eligible =
    row.availability === "AVAILABLE" &&
    (row.installPolicy === "AVAILABLE" || row.installPolicy === "INSTALLED_BY_DEFAULT") &&
    row.mustShowInstallationInterstitial !== true;
  if (!row.installed) return eligible && !installedVersion ? { status: "missing" } : unknown;
  if (row.availability !== "AVAILABLE") return unknown;
  const result: InstallerComponentRow = { ...unknown, status: "compatible" };
  // For a local marketplace row, localVersion is the source package, not the installed cache.
  const availableVersion = row.localVersion;
  if (
    eligible &&
    row.enabled === true &&
    installedVersion &&
    stable.test(installedVersion) &&
    typeof availableVersion === "string" &&
    stable.test(availableVersion) &&
    compareVersions(availableVersion, installedVersion) > 0
  ) {
    return { ...result, availableVersion, updateMode: "plugin-market" };
  }
  return result;
}

export async function inspectInstallerPdf(
  { userData, signal, offline }: InstallerInventoryOptions,
  binary?: string,
): Promise<InstallerComponentRow> {
  const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
  if (!isAbsolute(codexHome)) return { status: "unknown" };
  const installedVersion = await readInstalledPdfVersion(codexHome).catch(() => undefined);
  const fallback: InstallerComponentRow = {
    status: "unknown",
    ...(installedVersion && { installedVersion }),
  };
  if (offline || signal.aborted) return fallback;
  const profile = process.platform === "win32" ? process.env.USERPROFILE : homedir();
  if (!profile || !isAbsolute(profile)) return fallback;
  const marketRoot = join(
    profile,
    ".cache",
    "codex-runtimes",
    "codex-primary-runtime",
    "plugins",
    marketName,
  );
  const canonicalMarketRoot = await realpath(marketRoot).catch(() => undefined);
  if (!canonicalMarketRoot) return fallback;
  const paths = [...new Set([marketRoot, canonicalMarketRoot])].flatMap((root) => [
    join(root, ".agents", "plugins", "marketplace.json"),
    join(root, ".agents", "plugins", "api_marketplace.json"),
  ]);
  try {
    const server = await openAppServer({
      workspace: homedir(),
      binary:
        binary ??
        (process.env.CODEXBUN_CODEX_BINARY ||
          createCliPathSetting(userData, async () => []).read() ||
          createCliUpdater(userData).activeBinary() ||
          undefined),
      signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      purpose: "plugin-browse",
      onNotification() {},
      onDisconnect() {},
    });
    try {
      return inspectPdfCatalog(
        await server.request("plugin/list", {
          marketplaceKinds: ["local"],
          forceRefetch: false,
        }),
        installedVersion,
        paths,
      );
    } finally {
      await server.close();
    }
  } catch {
    return fallback;
  }
}
