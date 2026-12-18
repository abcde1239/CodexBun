// @vitest-environment node
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { provisionInstallerComponents } from "@host/app/installer/installerComponents.ts";

const { openAppServer, request, close, applyInstallerCuaDriver } = vi.hoisted(() => ({
  openAppServer: vi.fn(),
  request: vi.fn(),
  close: vi.fn(),
  applyInstallerCuaDriver: vi.fn(),
}));
vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer }));
vi.mock("@host/platform/windows/cua/cuaDriverRuntime.ts", () => ({ applyInstallerCuaDriver }));

let root: string;
let installer: string;
let pending: string;
let report: ReturnType<typeof vi.fn<(body: string, changed: boolean) => void>>;
const runtime = "openai-primary-runtime";
const plugin = (name: string, extra?: object) => ({
  id: name + "@" + runtime,
  name,
  installed: false,
  enabled: false,
  availability: "AVAILABLE",
  installPolicy: "AVAILABLE",
  source: { type: "local" },
  ...extra,
});
const empty = { marketplaces: [], marketplaceLoadErrors: [] };

beforeEach(async () => {
  vi.resetAllMocks();
  applyInstallerCuaDriver.mockResolvedValue("installed");
  root = await mkdtemp(join(tmpdir(), "codexbun-installer-components-"));
  installer = join(root, "CodexBun", "Installer");
  pending = join(installer, "pending-components.json");
  await mkdir(installer, { recursive: true });
  report = vi.fn();
  openAppServer.mockResolvedValue({ request, close });
  request.mockImplementation(async (method: string) => {
    if (method === "plugin/installed" || method === "plugin/list") return empty;
    if (method === "config/read") return { config: {}, layers: [] };
    throw new Error("Unexpected method " + method);
  });
});

afterEach(async () => {
  const prefix = join(tmpdir(), "codexbun-installer-components-");
  if (root.startsWith(prefix) && root.length > prefix.length)
    await rm(root, { recursive: true, force: true });
});

function launch(signal = new AbortController().signal) {
  return provisionInstallerComponents({
    localAppData: root,
    userData: join(root, "app-data"),
    binary: "fixture-codex",
    signal,
    report,
  });
}

async function publish(requestId: string, components: string[], bom = "") {
  const contents = bom + JSON.stringify({ version: 1, requestId, components });
  const staged = pending + ".fixture";
  await writeFile(staged, contents);
  await rename(staged, pending);
  return contents;
}

test("ignores absent, empty, and invalid selections without preparing any components", async () => {
  await launch();
  await publish("empty-request", []);
  await launch();
  await publish("invalid-request", ["word", "fish@random", "C:/payload.exe"]);
  await launch();
  await writeFile(
    pending,
    JSON.stringify({ version: 1, requestId: "with-command", components: ["word"], command: "x" }),
  );
  await launch();
  expect(openAppServer).not.toHaveBeenCalled();
  expect(applyInstallerCuaDriver).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

test("dispatches an explicit versioned update once and keeps PDF updates in plugin management", async () => {
  applyInstallerCuaDriver.mockResolvedValue("updated");
  const update = { action: "update", fromVersion: "0.52.0", targetVersion: "0.73.7" };
  await writeFile(
    pending,
    JSON.stringify({
      version: 2,
      requestId: "versioned",
      components: [
        { id: "cua-driver", ...update },
        {
          id: "pdf",
          action: "update",
          fromVersion: "26.1205.10000",
          targetVersion: "26.1205.12249",
        },
      ],
    }),
  );
  await launch();
  await launch();
  expect(applyInstallerCuaDriver).toHaveBeenCalledExactlyOnceWith(update, {
    userData: join(root, "app-data"),
    signal: expect.anything(),
    offline: false,
  });
  expect(openAppServer).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "已更新 · cua-driver\n暂不可用 · PDF\n可在「插件市场」中重新查找并安装插件。",
    false,
  );
});

test.each([
  { components: [{ id: "word", action: "install" }] },
  { components: [{ id: "cua-driver", action: "update", targetVersion: "0.73.7" }] },
  { components: [{ id: "cua-driver", action: "install", targetVersion: "0.73.7" }] },
  {
    components: [
      { id: "cua-driver", action: "install" },
      { id: "cua-driver", action: "install" },
    ],
  },
])("rejects malformed or built-in v2 choices %#", async ({ components }) => {
  await writeFile(pending, JSON.stringify({ version: 2, requestId: "invalid", components }));
  await launch();
  expect(applyInstallerCuaDriver).not.toHaveBeenCalled();
  expect(openAppServer).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

test("uses the current Codex catalog without a workspace and preserves disabled or installed plugins", async () => {
  const manifest = join(root, "runtime", "marketplace.json");
  request.mockImplementation(async (method: string) => {
    if (method === "plugin/installed") {
      return {
        marketplaces: [
          {
            name: runtime,
            path: manifest,
            plugins: [plugin("pdf", { installed: true, enabled: true })],
          },
        ],
      };
    }
    if (method === "plugin/list") {
      return {
        marketplaces: [
          { name: runtime, path: manifest, plugins: [plugin("documents"), plugin("spreadsheets")] },
          {
            name: "vertical",
            path: null,
            plugins: [
              {
                ...plugin("presentations"),
                source: { type: "remote" },
                remotePluginId: "plugin~ppt",
              },
            ],
          },
        ],
      };
    }
    if (method === "config/read") {
      return {
        config: {},
        layers: [
          {
            config: {
              plugins: { ["spreadsheets@" + runtime]: { enabled: false } },
            },
          },
        ],
      };
    }
    if (method === "plugin/install") return {};
    throw new Error("Unexpected method " + method);
  });
  const original = await publish(
    "first-request",
    ["word", "excel", "ppt", "pdf", "word"],
    "\uFEFF",
  );
  await launch();
  await launch();
  expect(await readFile(pending, "utf8")).toBe(original);
  expect(openAppServer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspace: homedir(), binary: "fixture-codex" }),
  );
  expect(request.mock.calls.filter(([method]) => method === "plugin/install")).toEqual([
    ["plugin/install", { marketplacePath: manifest, pluginName: "documents" }],
    ["plugin/install", { remoteMarketplaceName: "vertical", pluginName: "plugin~ppt" }],
  ]);
  expect(request.mock.calls.filter(([method]) => method === "plugin/list")).toHaveLength(1);
  expect(close).toHaveBeenCalledOnce();
  expect(applyInstallerCuaDriver).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "已准备 · Word、PowerPoint\n已保留停用设置 · Excel\n已安装 · PDF",
    true,
  );
});

test.runIf(process.arch === "x64")(
  "reports partial success when the Office marketplace cannot be reached and skips a legacy Windows Desktop request",
  async () => {
    request.mockImplementation(async (method: string, args: { marketplaceKinds?: string[] }) => {
      if (method === "plugin/installed") return empty;
      if (method === "config/read") return { config: {}, layers: [] };
      if (method === "plugin/list" && args.marketplaceKinds?.includes("vertical"))
        throw new Error("private failure must not surface");
      if (method === "plugin/list") return empty;
      throw new Error("Unexpected method " + method);
    });
    await publish("partial", ["word", "windows-desktop", "pdf", "cua-driver"]);
    await launch();
    await launch();
    expect(applyInstallerCuaDriver).toHaveBeenCalledExactlyOnceWith(
      { action: "install" },
      { userData: join(root, "app-data"), signal: expect.anything(), offline: false },
    );
    expect(request.mock.calls.filter(([method]) => method === "plugin/list")).toEqual([
      ["plugin/list", { marketplaceKinds: ["local", "vertical"] }],
      ["plugin/list", { marketplaceKinds: ["local"] }],
    ]);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      "暂不可用 · Word、PDF\n已准备 · cua-driver\n可在「插件市场」中重新查找并安装插件。",
      false,
    );
  },
);

test("reports a failed driver and unavailable catalog once, then leaves both for manual retry", async () => {
  applyInstallerCuaDriver.mockRejectedValue(new Error("private download URL"));
  openAppServer.mockRejectedValue(new Error("private engine path"));
  await publish("offline", ["cua-driver", "word", "excel"]);
  await launch();
  await launch();
  expect(applyInstallerCuaDriver).toHaveBeenCalledOnce();
  expect(openAppServer).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "安装失败 · cua-driver、Word、Excel\n可在「设置 → 电脑操控」启用 @Computer 电脑任务时重试。\n可在「插件市场」中重新查找并安装插件。",
    false,
  );
});

test("respects plugin policy, blocks ambiguous IDs and rejects arbitrary catalog source types", async () => {
  const manifest = join(root, "runtime", "marketplace.json");
  request.mockImplementation(async (method: string) => {
    if (method === "plugin/installed") return empty;
    if (method === "config/read") return { config: {}, layers: [] };
    if (method === "plugin/list")
      return {
        marketplaces: [
          {
            name: runtime,
            path: manifest,
            plugins: [
              plugin("documents", { mustShowInstallationInterstitial: true }),
              plugin("spreadsheets", { installPolicy: "NOT_AVAILABLE" }),
              plugin("presentations", { source: { type: "npm", package: "unrelated" } }),
              plugin("pdf"),
              plugin("pdf"),
            ],
          },
        ],
      };
    throw new Error("Unexpected method " + method);
  });
  await publish("policy", ["word", "excel", "ppt", "pdf"]);
  await launch();
  expect(request.mock.calls.some(([method]) => method === "plugin/install")).toBe(false);
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "暂不可用 · Word、Excel、PowerPoint、PDF\n可在「插件市场」中重新查找并安装插件。",
    false,
  );
});

test("preserves a global plugin opt-out before any marketplace request", async () => {
  request.mockImplementation(async (method: string) => {
    if (method === "plugin/installed") return empty;
    if (method === "config/read") return { config: { features: { plugins: false } }, layers: [] };
    throw new Error("Unexpected method " + method);
  });
  await publish("plugins-disabled", ["word", "windows-desktop"]);
  await launch();
  expect(request.mock.calls.some(([method]) => method === "plugin/list")).toBe(false);
  expect(report).toHaveBeenCalledExactlyOnceWith("已保留停用设置 · Word", false);
});

test("serializes overlapping launches and keeps a newer installer request intact", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  applyInstallerCuaDriver.mockImplementationOnce(async () => {
    entered.resolve();
    await finish.promise;
  });
  await publish("first", ["cua-driver"]);
  const active = launch();
  await entered.promise;
  const next = await publish("second", ["pdf"]);
  try {
    await launch();
    expect(openAppServer).not.toHaveBeenCalled();
  } finally {
    finish.resolve();
    await active;
  }
  expect(await readFile(pending, "utf8")).toBe(next);
  await launch();
  expect(applyInstallerCuaDriver).toHaveBeenCalledOnce();
  expect(openAppServer).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledTimes(2);
});

test("on cancellation leaves unattempted components pending and does not replay the dispatched operation", async () => {
  const controller = new AbortController();
  applyInstallerCuaDriver.mockImplementationOnce(
    async (_action: unknown, { signal }: { signal: AbortSignal }) => {
      controller.abort();
      signal.throwIfAborted();
    },
  );
  await publish("cancelled", ["cua-driver", "pdf"]);
  await launch(controller.signal);
  expect(openAppServer).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
  await launch();
  expect(openAppServer).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(applyInstallerCuaDriver).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "安装中断 · cua-driver\n暂不可用 · PDF\n可在「设置 → 电脑操控」启用 @Computer 电脑任务时重试。\n可在「插件市场」中重新查找并安装插件。",
    false,
  );
});

test("closes the catalog connection on cancellation and skips the interrupted install on resume", async () => {
  const controller = new AbortController();
  const manifest = join(root, "runtime", "marketplace.json");
  request.mockImplementation(async (method: string) => {
    if (method === "plugin/installed") return empty;
    if (method === "config/read") return { config: {}, layers: [] };
    if (method === "plugin/list")
      return {
        marketplaces: [
          {
            name: runtime,
            path: manifest,
            plugins: [plugin("documents"), plugin("pdf")],
          },
        ],
      };
    if (method === "plugin/install" && !controller.signal.aborted) {
      controller.abort();
      controller.signal.throwIfAborted();
    }
    return {};
  });
  await publish("interrupted-rpc", ["word", "pdf"]);
  await launch(controller.signal);
  expect(close).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  await launch();
  expect(close).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.filter(([method]) => method === "plugin/install")).toEqual([
    ["plugin/install", { marketplacePath: manifest, pluginName: "documents" }],
    ["plugin/install", { marketplacePath: manifest, pluginName: "pdf" }],
  ]);
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "安装中断 · Word\n已准备 · PDF\n可在「插件市场」中重新查找并安装插件。",
    true,
  );
});
