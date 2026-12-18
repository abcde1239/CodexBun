// @vitest-environment node
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { resourceManager } from "@host/workspace/resources/resourceManagement.ts";

const request = vi.hoisted(() => vi.fn());
vi.mock("@host/codex/client/appServer.ts", () => ({
  openAppServer: async () => ({ request, close: async () => {} }),
}));

const home = join(homedir(), ".codex");
const folder = join(home, "fixture-marketplace");
const manifest = (root: string) => join(root, ".agents", "plugins", "marketplace.json");
const git = { source_type: "git", source: "https://example.com/market.git", ref: "main" };
const local = { source_type: "local", source: folder };
const group = "marketplaces" as const;
const manager = () => resourceManager(".", () => undefined, new AbortController().signal);

function config(marketplaces: Record<string, unknown>, extraLayers: unknown[] = []) {
  return {
    config: { marketplaces },
    layers: [
      { name: { type: "user", file: join(home, "config.toml") }, config: { marketplaces } },
      ...extraLayers,
    ],
  };
}

beforeEach(() => {
  vi.stubEnv("CODEX_HOME", home);
  request.mockReset();
});

test("lists configured sources, counts only matching local inventory, and keeps empty sources", async () => {
  request.mockResolvedValueOnce(config({ local, git, missing: git })).mockResolvedValueOnce({
    marketplaces: [
      {
        name: "git",
        path: manifest(join(home, ".tmp", "marketplaces", "git")),
        plugins: [{ id: "demo@git", name: "demo" }],
      },
      { name: "missing", path: manifest(folder), plugins: [] },
      { name: "builtin", path: manifest(folder), plugins: [] },
    ],
    marketplaceLoadErrors: [],
  });
  const listing = await manager().list({ group });
  expect(listing.partial).toBe(true);
  expect(
    listing.entries.map(({ title, source, pluginCount, canUpdate, canRemove }) => ({
      title,
      source,
      pluginCount,
      canUpdate,
      canRemove,
    })),
  ).toEqual([
    { title: "local", source: folder, pluginCount: 0, canUpdate: undefined, canRemove: true },
    { title: "git", source: git.source, pluginCount: 1, canUpdate: true, canRemove: true },
    {
      title: "missing",
      source: git.source,
      pluginCount: undefined,
      canUpdate: true,
      canRemove: true,
    },
  ]);
  expect(request.mock.calls).toEqual([
    ["config/read", { includeLayers: true }],
    ["plugin/list", { marketplaceKinds: ["local"] }],
  ]);
});

test("keeps configured sources with unknown counts if the local inventory fails", async () => {
  request.mockResolvedValueOnce(config({ local })).mockRejectedValueOnce(new Error("private"));
  expect(await manager().list({ group })).toMatchObject({
    partial: true,
    entries: [{ title: "local", canRemove: true }],
  });
});

test("rereads marketplace identity and supported actions before writing a named source", async () => {
  const inventory = { marketplaces: [], marketplaceLoadErrors: [] };
  const host = manager();
  let settings = config({ git, local });
  request.mockImplementation(async (method) => {
    if (method === "config/read") return settings;
    if (method === "plugin/list") return inventory;
    if (method === "marketplace/upgrade") return { selectedMarketplaces: ["git"], errors: [] };
    if (method === "marketplace/remove") return { marketplaceName: "local" };
    throw new Error("Unexpected RPC");
  });
  const [gitRow, localRow] = (await host.list({ group })).entries;
  const update = { group, action: "update", key: gitRow!.key } as const;
  const remove = { group, action: "remove", key: localRow!.key } as const;
  settings = config({ git: { ...git, ref: "changed" }, local });
  await expect(host.change(update)).rejects.toThrow();
  settings = config({ git, local }, [
    { name: { type: "system" }, config: { marketplaces: { local } } },
  ]);
  await expect(host.change(remove)).rejects.toThrow();
  await expect(host.change({ ...remove, action: "update" })).rejects.toThrow();
  await expect(host.change({ ...update, action: "disable" })).rejects.toThrow();
  expect(request.mock.calls.filter(([method]) => method.startsWith("marketplace/"))).toEqual([]);
  settings = config({ git, local });
  await host.change(update);
  await host.change(remove);
  expect(request.mock.calls.slice(-6)).toEqual([
    ["config/read", { includeLayers: true }],
    ["plugin/list", { marketplaceKinds: ["local"] }],
    ["marketplace/upgrade", { marketplaceName: "git" }],
    ["config/read", { includeLayers: true }],
    ["plugin/list", { marketplaceKinds: ["local"] }],
    ["marketplace/remove", { marketplaceName: "local" }],
  ]);
});
