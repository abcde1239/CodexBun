import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  inspectInstallerPdf,
  inspectPdfCatalog,
  readInstalledPdfVersion,
} from "@host/app/installer/installerPdf.ts";

const marketName = "openai-primary-runtime";
let root: string;
let market: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-pdf-inventory-"));
  market = join(root, ".agents", "plugins", "marketplace.json");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function installed(directory: string, version: string) {
  const parent = join(root, "plugins", "cache", marketName, "pdf", directory, ".codex-plugin");
  await mkdir(parent, { recursive: true });
  await writeFile(join(parent, "plugin.json"), JSON.stringify({ name: "pdf", version }));
}

function catalog(path: string, version: string, overrides?: object) {
  return {
    marketplaces: [
      {
        name: marketName,
        path,
        plugins: [
          {
            id: "pdf@" + marketName,
            name: "pdf",
            installed: true,
            enabled: true,
            availability: "AVAILABLE",
            installPolicy: "AVAILABLE",
            source: { type: "local", path: join(root, "plugins", "pdf") },
            localVersion: version,
            ...overrides,
          },
        ],
      },
    ],
  };
}

test("compares the installed package with the managed PDF catalog and offers only a manual update", async () => {
  await installed("26.101.10", "26.101.10");
  await installed("26.930.200", "26.930.200");
  const actual = await readInstalledPdfVersion(root);
  expect(actual).toBe("26.930.200");
  expect(inspectPdfCatalog(catalog(market, "26.1205.12249"), actual, [market])).toEqual({
    status: "compatible",
    installedVersion: "26.930.200",
    availableVersion: "26.1205.12249",
    updateMode: "plugin-market",
  });
});

test("preserves the preferred local install and omits unavailable or untrusted targets", async () => {
  await installed("26.1205.12249", "26.1205.12249");
  await installed("local", "26.930.200");
  const actual = await readInstalledPdfVersion(root);
  expect(actual).toBe("26.930.200");
  const current = { status: "compatible", installedVersion: actual };
  expect(
    inspectPdfCatalog(catalog(market, "26.1205.12249", { enabled: false }), actual, [market]),
  ).toEqual(current);
  expect(
    inspectPdfCatalog(
      catalog(market, "26.1205.12249", { mustShowInstallationInterstitial: true }),
      actual,
      [market],
    ),
  ).toEqual(current);
  expect(inspectPdfCatalog(catalog(market, "26.1205.12249-rc.1"), actual, [market])).toEqual(
    current,
  );
  expect(inspectPdfCatalog(catalog(market, "26.101.10"), actual, [market])).toEqual(current);
  expect(
    inspectPdfCatalog(catalog(join(root, "unmanaged.json"), "26.1205.12249"), actual, [market]),
  ).toEqual({ status: "unknown", installedVersion: actual });
  expect(inspectPdfCatalog(catalog(market, "26.1205.12249"), undefined, [market])).toEqual({
    status: "compatible",
  });
  vi.stubEnv("CODEX_HOME", root);
  expect(
    await inspectInstallerPdf({
      userData: root,
      offline: true,
      signal: new AbortController().signal,
    }),
  ).toEqual({ status: "unknown", installedVersion: actual });
});
