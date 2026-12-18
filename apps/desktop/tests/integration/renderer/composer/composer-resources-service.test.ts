import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type {
  ComposerResourceKind,
  ComposerResourceList,
} from "@shared/composer/composerResources";

const { getDesktopRpc, request } = vi.hoisted(() => ({
  getDesktopRpc: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({ isDesktop: true, getDesktopRpc }));

let list: typeof import("@renderer/services/composer/composerResources").listComposerResources;
let now: number;
const catalog = (name: string, kind: ComposerResourceKind = "plugins"): ComposerResourceList => ({
  names: [name],
  partial: false,
  references: [{ kind, name, handle: `opaque-${name}` }],
});

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  getDesktopRpc.mockResolvedValue({ request: { listComposerResources: request } });
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  ({ listComposerResources: list } = await import("@renderer/services/composer/composerResources"));
});

afterEach(() => vi.restoreAllMocks());

test("coalesces pending lookups only for the same exact project and resource kind", async () => {
  const held = Promise.withResolvers<ComposerResourceList>();
  request
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(catalog("other project"))
    .mockResolvedValueOnce(catalog("other kind", "apps"));

  const first = list("project/one", "plugins");
  const second = list("project/one", "plugins");
  const other = list("project/two", "plugins");
  const apps = list("project/one", "apps");

  await expect(other).resolves.toEqual(catalog("other project"));
  await expect(apps).resolves.toEqual(catalog("other kind", "apps"));
  expect(getDesktopRpc).toHaveBeenCalledTimes(3);
  expect(request.mock.calls).toEqual([
    [{ workspacePath: "project/one", kind: "plugins" }, { maxRequestTime: 16_000 }],
    [{ workspacePath: "project/two", kind: "plugins" }, { maxRequestTime: 16_000 }],
    [{ workspacePath: "project/one", kind: "apps" }, { maxRequestTime: 16_000 }],
  ]);

  held.resolve(catalog("first"));
  const [a, b] = await Promise.all([first, second]);
  expect(a).toEqual(catalog("first"));
  a.names.push("unexpected");
  a.references![0].name = "unexpected";
  expect(b).toEqual(catalog("first"));
  await expect(list("project/one", "plugins")).resolves.toEqual(catalog("first"));
  await expect(list("project/two", "plugins")).resolves.toEqual(catalog("other project"));
  await expect(list("project/one", "apps")).resolves.toEqual(catalog("other kind", "apps"));
  expect(request).toHaveBeenCalledTimes(3);
});

test("workspace preload starts skills while plugins are unresolved and skips the old workspace's app read", async () => {
  const { preloadWorkspaceComposerResources } =
    await import("@renderer/services/composer/preloadWorkspaceComposerResources");
  const plugins = Promise.withResolvers<ComposerResourceList>();
  request.mockReturnValueOnce(plugins.promise).mockResolvedValueOnce(catalog("skill", "skills"));
  let current = true;
  const preload = preloadWorkspaceComposerResources("project", () => current);
  await expect(list("project", "skills")).resolves.toEqual(catalog("skill", "skills"));
  expect(request.mock.calls.map(([params]) => params)).toEqual([
    { workspacePath: "project", kind: "plugins" },
    { workspacePath: "project", kind: "skills" },
  ]);

  current = false;
  plugins.reject(new Error("plugin read failed"));
  await preload;
  expect(request).toHaveBeenCalledTimes(2);
});

test("caches complete results from settlement for a short TTL, without extending on reads", async () => {
  const held = Promise.withResolvers<ComposerResourceList>();
  const empty = { names: [], partial: false };
  request.mockReturnValueOnce(held.promise).mockResolvedValueOnce(catalog("fresh"));

  const initial = list("project", "plugins");
  now = 6_000;
  held.resolve(empty);
  await expect(initial).resolves.toEqual(empty);

  now = 125_999;
  await expect(list("project", "plugins")).resolves.toEqual(empty);
  expect(request).toHaveBeenCalledTimes(1);
  now = 126_000;
  await expect(list("project", "plugins")).resolves.toEqual(catalog("fresh"));
  expect(request).toHaveBeenCalledTimes(2);
});

test("a catalog invalidated during preload cannot replace a new catalog or evict its pending lookup", async () => {
  const { publishResourceChange } = await import("@renderer/services/composer/resourceEvents");
  const old = Promise.withResolvers<ComposerResourceList>();
  const fresh = Promise.withResolvers<ComposerResourceList>();
  request.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
  const warm = list("project", "plugins");
  publishResourceChange();
  const first = list("project", "plugins");
  old.resolve(catalog("old"));
  await warm;
  const joined = list("project", "plugins");
  fresh.resolve(catalog("fresh"));
  expect(await first).toEqual(catalog("fresh"));
  expect(await joined).toEqual(catalog("fresh"));
  expect(request).toHaveBeenCalledTimes(2);
});

test("evicts the least recently used complete result when the cache is full", async () => {
  request.mockResolvedValue(catalog("name"));
  for (let i = 0; i < 24; i++) await list(`project/${i}`, "plugins");
  await list("project/0", "plugins");
  await list("project/24", "plugins");
  await list("project/0", "plugins");
  expect(request).toHaveBeenCalledTimes(25);
  await list("project/1", "plugins");
  expect(request).toHaveBeenCalledTimes(26);
});

test("retries failures and briefly reuses a partial reply unless explicitly refreshed", async () => {
  getDesktopRpc.mockRejectedValueOnce(new Error("connection failed"));
  const held = Promise.withResolvers<ComposerResourceList>();
  const partial = { names: ["partial"], partial: true };
  request
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(partial)
    .mockResolvedValueOnce(catalog("recovered"));
  await expect(list("project", "plugins")).rejects.toThrow("connection failed");
  expect(request).not.toHaveBeenCalled();

  const first = list("project", "plugins");
  const second = list("project", "plugins");
  const rejected = Promise.all([
    expect(first).rejects.toThrow("request failed"),
    expect(second).rejects.toThrow("request failed"),
  ]);
  held.reject(new Error("request failed"));
  await rejected;
  expect(request).toHaveBeenCalledTimes(1);

  await expect(list("project", "plugins")).resolves.toEqual(partial);
  now = 1_999;
  await expect(list("project", "plugins")).resolves.toEqual(partial);
  expect(request).toHaveBeenCalledTimes(2);
  now = 2_000;
  await expect(list("project", "plugins")).resolves.toEqual(catalog("recovered"));
  expect(request).toHaveBeenCalledTimes(3);

  request.mockResolvedValueOnce(partial).mockResolvedValueOnce(catalog("refreshed"));
  await expect(list("project", "plugins", true)).resolves.toEqual(partial);
  await expect(list("project", "plugins", true)).resolves.toEqual(catalog("refreshed"));
  expect(request).toHaveBeenCalledTimes(5);
});

test("fresh renderer module instances neither share in-flight lookups nor cached handles", async () => {
  const held = Promise.withResolvers<ComposerResourceList>();
  request.mockReturnValueOnce(held.promise).mockResolvedValueOnce(catalog("second window"));
  const firstWindow = list("project", "plugins");
  await Promise.resolve();
  vi.resetModules();
  const { listComposerResources: secondWindow } =
    await import("@renderer/services/composer/composerResources");
  await expect(secondWindow("project", "plugins")).resolves.toEqual(catalog("second window"));
  held.resolve(catalog("first window"));
  await expect(firstWindow).resolves.toEqual(catalog("first window"));
  await expect(list("project", "plugins")).resolves.toEqual(catalog("first window"));
  await expect(secondWindow("project", "plugins")).resolves.toEqual(catalog("second window"));
  expect(request).toHaveBeenCalledTimes(2);
});
