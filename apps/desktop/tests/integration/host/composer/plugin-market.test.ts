// @vitest-environment node
import { expect, test, vi } from "vite-plus/test";
import { linkSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { browseComposerResource } from "@host/codex/resources/resourceBrowse";
import { readComposerResources } from "@host/codex/resources/composerResources";
import { resourceManager, withResourceWrite } from "@host/workspace/resources/resourceManagement";
const request = vi.hoisted(() => vi.fn());
const close = vi.hoisted(() => vi.fn(async () => {}));
const connect = vi.hoisted(() => vi.fn(async () => ({ request, close })));
vi.mock("@host/codex/client/appServer.ts", () => ({
  openAppServer: connect,
}));
const writeReceipt = {
  status: "ok",
  version: "fixture",
  filePath: join(process.cwd(), "config.toml"),
};

test("marketplace add forwards optional Git fields and validates them before issuing the write", async () => {
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const change = {
    group: "market",
    action: "addMarketplace",
    source: "git@github.com:example/plugins.git",
  } as const;
  request.mockReset().mockResolvedValue({});
  await manager.change({ ...change, refName: "release/1", sparsePaths: ["plugins/design"] });
  expect(request).toHaveBeenCalledWith("marketplace/add", {
    source: change.source,
    refName: "release/1",
    sparsePaths: ["plugins/design"],
  });
  await expect(manager.change({ ...change, sparsePaths: ["../other"] })).rejects.toThrow();
  await expect(manager.change({ ...change, refName: "-f" })).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

test("a managed read returns before server teardown and the window still waits for it", async () => {
  const reply = Promise.withResolvers<{ marketplaces: never[] }>();
  const shutdown = Promise.withResolvers<void>();
  request.mockReturnValueOnce(reply.promise);
  close.mockImplementationOnce(() => shutdown.promise);
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const listing = manager.list({ group: "plugins" });
  let drained = false;
  const cleanup = manager.drainReads().then(() => {
    drained = true;
  });
  try {
    reply.resolve({ marketplaces: [] });
    expect((await listing).partial).toBe(false);
    expect(drained).toBe(false);
  } finally {
    shutdown.resolve();
    await cleanup;
  }
  expect(drained).toBe(true);
});

test("managed skill reads use the engine index; explicit refresh and writes rescan the target project", async () => {
  const cwd = process.cwd();
  const skill = { name: "Outline", path: join(cwd, "SKILL.md"), enabled: true };
  const manager = resourceManager(".", () => cwd, new AbortController().signal);
  request
    .mockClear()
    .mockImplementation(async (method: string) =>
      method === "skills/list"
        ? { data: [{ cwd, skills: [skill], errors: [] }] }
        : { effectiveEnabled: false },
    );
  const list = await manager.list({ group: "skills" });
  await manager.list({ group: "skills", refresh: true });
  await manager.change({ group: "skills", action: "disable", key: list.entries[0]!.key });
  expect(request.mock.calls).toEqual([
    ["skills/list", { cwds: [cwd], forceReload: false }],
    ["skills/list", { cwds: [cwd], forceReload: true }],
    ["skills/list", { cwds: [cwd], forceReload: true }],
    ["skills/config/write", { path: skill.path, enabled: false }],
  ]);
});

test("remote lifecycle uses the catalog service ID, revalidates actions and never uninstalls a suggested plugin", async () => {
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const plugin = {
    name: "canvas",
    id: "canvas@openai-curated-remote",
    installed: false,
    enabled: false,
    source: { type: "remote" },
    remotePluginId: "p~234",
    availability: "AVAILABLE",
    installPolicy: "AVAILABLE",
  };
  request.mockImplementation(async (method: string, params: { value?: boolean }) => {
    if (method === "plugin/list" || method === "plugin/installed")
      return {
        marketplaces: [{ name: "workspace-directory", path: null, plugins: [{ ...plugin }] }],
      };
    if (method === "config/value/write") {
      plugin.enabled = params.value === true;
      return writeReceipt;
    }
    return {};
  });
  const row = (await manager.list({ group: "market", refresh: true })).entries.find(
    (r) => r.source === plugin.id,
  )!;
  expect(request).toHaveBeenCalledWith(
    "plugin/list",
    expect.objectContaining({ forceRefetch: true }),
  );
  const change = { group: "market", key: row.key } as const;
  await expect(manager.change({ ...change, action: "uninstall" })).rejects.toThrow();
  await manager.change({ ...change, action: "install" });
  expect(request).toHaveBeenCalledWith("plugin/install", {
    remoteMarketplaceName: "workspace-directory",
    pluginName: "p~234",
  });
  plugin.installed = true;
  plugin.enabled = true;
  await expect(manager.change({ ...change, action: "install" })).rejects.toThrow();
  await manager.change({ ...change, action: "update" });
  expect(request).toHaveBeenLastCalledWith("plugin/install", {
    remoteMarketplaceName: "workspace-directory",
    pluginName: "p~234",
  });
  await manager.change({ ...change, action: "disable" });
  expect(request).toHaveBeenCalledWith("config/value/write", {
    keyPath: 'plugins."canvas@openai-curated-remote".enabled',
    value: false,
    mergeStrategy: "upsert",
  });
  await manager.drainToggles();
  plugin.enabled = false;
  await expect(manager.change({ ...change, action: "update" })).rejects.toThrow();
  await manager.change({ ...change, action: "enable" });
  await manager.drainToggles();
  await manager.change({ ...change, action: "uninstall" });
  expect(request).toHaveBeenCalledWith("plugin/uninstall", { pluginId: "p~234" });
  plugin.remotePluginId = "new-id";
  await expect(manager.change({ ...change, action: "uninstall" })).rejects.toThrow();
});

test("catalog separates curated identity, installation, enablement and source ownership", async () => {
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const word = {
    id: "documents@openai-primary-runtime",
    name: "documents",
    availability: "AVAILABLE",
    installed: false,
    enabled: false,
  };
  const bundled = {
    ...word,
    id: "word@codexbun-office",
    name: "word",
    installed: true,
    enabled: false,
  };
  request.mockReset().mockResolvedValue({
    marketplaces: [
      {
        name: "openai-primary-runtime",
        path: null,
        plugins: [{ ...word, remotePluginId: "offer-1" }],
      },
      { name: "codexbun-office", path: join(process.cwd(), "office.json"), plugins: [bundled] },
    ],
  });
  const { entries } = await manager.list({ group: "market" });
  expect(entries).toMatchObject([
    {
      kind: "plugin",
      owner: "engine",
      sourceType: "remote-marketplace",
      featured: true,
      installed: false,
      enabled: false,
      availability: "available",
    },
    {
      kind: "plugin",
      owner: "engine",
      sourceType: "local-marketplace",
      featured: true,
      installed: true,
      enabled: false,
      availability: "available",
    },
  ]);
  expect(entries[0]?.key).not.toBe(entries[1]?.key);
  expect(entries.every((entry) => !Object.hasOwn(entry, "selected"))).toBe(true);
});

test("distinct plugin sources with one engine ID cannot mutate a shared config key", async () => {
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const plugin = {
    id: "sample@fixture",
    name: "sample",
    installed: true,
    enabled: true,
    availability: "AVAILABLE",
  };
  const rows = ["first", "other"].map((name) => ({
    name: "fixture",
    path: join(process.cwd(), name + ".json"),
    plugins: [plugin],
  }));
  request.mockReset().mockImplementation(async (method: string) => {
    if (method === "plugin/list" || method === "plugin/installed") return { marketplaces: rows };
    return writeReceipt;
  });
  const result = await manager.list({ group: "market" });
  expect(result.entries).toHaveLength(2);
  expect(result.entries[0]?.key).not.toBe(result.entries[1]?.key);
  expect(result.entries).toMatchObject([
    { state: "blocked", installed: true, enabled: true, availability: "available" },
    { state: "blocked", installed: true, enabled: true, availability: "available" },
  ]);
  for (const action of ["disable", "uninstall", "update"] as const)
    await expect(
      manager.change({ group: "market", key: result.entries[0]!.key, action }),
    ).rejects.toThrow();
  expect(
    request.mock.calls.every(
      ([method]) => method === "plugin/list" || method === "plugin/installed",
    ),
  ).toBe(true);
});

test.each([
  ["disable", "duplicate"],
  ["uninstall", "duplicate"],
  ["uninstall", "replacement"],
] as const)(
  "a market %s rejects a %s installed source before touching a shared engine ID",
  async (action, source) => {
    const { plugin, catalog } = toggleFixture();
    const manager = resourceManager(".", () => undefined, new AbortController().signal);
    const { entries } = await manager.list({ group: "market" });
    await manager.drainReads();
    const original = catalog();
    const conflicting = {
      ...original.marketplaces[0]!,
      path: join(process.cwd(), "other-market.json"),
    };
    request.mockImplementation(async (method: string) => {
      if (method === "plugin/list") return original;
      if (method === "plugin/installed") {
        return {
          marketplaces:
            source === "duplicate" ? [...original.marketplaces, conflicting] : [conflicting],
        };
      }
      if (method === "plugin/uninstall") return {};
      if (method === "config/value/write") {
        plugin.enabled = false;
        return writeReceipt;
      }
      throw Error("Unexpected fixture request");
    });
    await expect(
      manager.change({ group: "market", key: entries[0]!.key, action }),
    ).rejects.toThrow();
    await manager.drainToggles();
    expect(
      request.mock.calls.some(
        ([method]) => method === "config/value/write" || method === "plugin/uninstall",
      ),
    ).toBe(false);
    expect(plugin.enabled).toBe(true);
  },
);

test("same-name MCP tools keep plugin ownership; environment aliases cannot share a write target", async () => {
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const names = { name: "report", tools: { a: { name: "read" } }, runtimeStatus: "connected" };
  request.mockReset().mockImplementation(async (method: string, args: { cursor?: string }) => {
    if (method === "config/read")
      return {
        layers: [{ name: { type: "user" }, version: "v1", config: {} }],
        config: { mcp_servers: { report: { command: "fixture" } } },
      };
    if (method === "mcpServerStatus/list")
      return args.cursor
        ? {
            data: [
              { ...names, pluginId: null, environmentId: "remote" },
              { ...names, pluginId: "suite@market" },
            ],
          }
        : { data: [{ ...names, pluginId: null }], nextCursor: "more" };
    return writeReceipt;
  });
  const result = await manager.list({ group: "mcpTools" });
  expect(result.entries.map(({ state }) => state)).toEqual(["blocked", "blocked", "enabled"]);
  expect(new Set(result.entries.map(({ key }) => key)).size).toBe(3);
  expect(result.entries[2]).toMatchObject({
    kind: "mcp-tool",
    owner: "engine",
    provider: "suite@market",
  });
  await expect(
    manager.change({ group: "mcpTools", key: result.entries[0]!.key, action: "disable" }),
  ).rejects.toThrow();
  expect(request.mock.calls.some(([method]) => method === "config/value/write")).toBe(false);
  await manager.change({ group: "mcpTools", key: result.entries[2]!.key, action: "disable" });
  expect(request).toHaveBeenCalledWith(
    "config/value/write",
    expect.objectContaining({
      keyPath: '"plugins"."suite@market"."mcp_servers"."report"."disabled_tools"',
    }),
  );
});

test("an MCP status row with unknown ownership cannot use a same-name config address", async () => {
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const server = { name: "report", tools: { a: { name: "read" } } };
  let statusRows: (typeof server & { pluginId?: string | null })[] = [
    { ...server, pluginId: null },
  ];
  request.mockImplementation(async (method: string) => {
    if (method === "config/read")
      return {
        layers: [{ name: { type: "user" }, version: "v1", config: {} }],
        config: { mcp_servers: { report: { command: "fixture" } } },
      };
    if (method === "mcpServerStatus/list") return { data: statusRows };
    return writeReceipt;
  });
  const { entries } = await manager.list({ group: "mcpTools" });
  expect(entries[0]?.state).toBe("enabled");
  statusRows = [server];
  expect(await manager.list({ group: "mcpTools" })).toEqual({ entries: [], partial: true });
  const change = { group: "mcpTools", key: entries[0]!.key, action: "disable" } as const;
  await expect(manager.change(change)).rejects.toThrow();
  statusRows.push({ ...server, pluginId: null });
  expect(await manager.list({ group: "mcpTools" })).toMatchObject({
    entries: [{ key: change.key, state: "blocked" }],
    partial: true,
  });
  await expect(manager.change(change)).rejects.toThrow();
  expect(request.mock.calls.some(([method]) => method === "config/value/write")).toBe(false);
});

function toggleFixture() {
  const path = join(process.cwd(), "test-market.json");
  const plugin = {
    id: "sample@local",
    name: "sample",
    source: { type: "local", path: "./sample" },
    availability: "AVAILABLE",
    installed: true,
    enabled: true,
  };
  const catalog = (row = plugin) => ({ marketplaces: [{ name: "local", path, plugins: [row] }] });
  request
    .mockClear()
    .mockImplementation(
      async (method: string, params: { value?: boolean; marketplaceKinds?: string[] }) => {
        if (method === "plugin/list" && params.marketplaceKinds?.includes("vertical"))
          throw Error("remote listing unavailable");
        if (method === "plugin/list" || method === "plugin/installed")
          return catalog({ ...plugin });
        if (method === "config/value/write") {
          plugin.enabled = params.value === true;
          return writeReceipt;
        }
        throw Error("Unexpected fixture request");
      },
    );
  return { plugin, catalog };
}

test.each(["same", "other", "stale", "cancelled"] as const)(
  "partial-market toggle reserves one fresh inverse during verified drain (%s window)",
  async (mode) => {
    const { plugin } = toggleFixture();
    const first = resourceManager(".", () => undefined, new AbortController().signal);
    const lifetime = new AbortController();
    const second = mode === "same" ? first : resourceManager(".", () => undefined, lifetime.signal);
    const market = await first.list({ group: "market" });
    await first.drainReads();
    expect(market.partial).toBe(true);
    const key = market.entries.find(({ source }) => source === plugin.id)!.key;
    const closed = Promise.withResolvers<void>();
    close.mockClear().mockImplementationOnce(() => closed.promise);

    await first.change({ group: "market", key, action: "disable" });
    expect(plugin.enabled).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    let drained = false;
    const drain = first.drainToggles().then(() => {
      drained = true;
    });
    const inverse = second.change({ group: "market", key, action: "enable" });
    const result = inverse.then(
      () => true,
      () => false,
    );
    try {
      expect(drained).toBe(false);
      await expect(first.change({ group: "market", key, action: "enable" })).rejects.toThrow();
      await expect(withResourceWrite(async () => {})).rejects.toThrow();
      expect(request.mock.calls.filter(([method]) => method === "config/value/write")).toHaveLength(
        1,
      );
      if (mode === "stale") plugin.source = { type: "local", path: "./replaced" };
      if (mode === "cancelled") {
        lifetime.abort();
        await expect(result).resolves.toBe(false);
        await second.drainToggles();
      }
    } finally {
      closed.resolve();
      await drain;
    }
    const valid = mode === "same" || mode === "other";
    await expect(result).resolves.toBe(valid);
    await second.drainToggles();
    expect(plugin.enabled).toBe(valid);
    expect(request.mock.calls.filter(([method]) => method === "config/value/write")).toHaveLength(
      valid ? 2 : 1,
    );
  },
);

test.each(["stale", "wrong-source", "duplicate", "overridden", "missing", "abort"] as const)(
  "toggle keeps write exclusion and rejects an unverified receipt (%s)",
  async (failure) => {
    const { plugin, catalog } = toggleFixture();
    const lifetime = new AbortController();
    const manager = resourceManager(".", () => undefined, lifetime.signal);
    const row = (await manager.list({ group: "plugins" })).entries.find(
      ({ source }) => source === plugin.id,
    )!;
    await manager.drainReads();
    const written = Promise.withResolvers<unknown>();
    const closed = Promise.withResolvers<void>();
    const closeStarted = Promise.withResolvers<void>();
    request
      .mockImplementationOnce(async () => catalog({ ...plugin }))
      .mockReturnValueOnce(written.promise);
    if (failure === "stale" || failure === "wrong-source" || failure === "duplicate") {
      const disabled = { ...plugin, enabled: false };
      const current =
        failure === "wrong-source"
          ? catalog({ ...disabled, source: { ...plugin.source, path: "./different" } })
          : catalog(failure === "stale" ? { ...plugin } : disabled);
      if (failure === "duplicate") current.marketplaces[0]!.plugins.push(disabled);
      request.mockResolvedValueOnce(current);
    } else if (failure === "abort") {
      request.mockImplementationOnce(async () => {
        lifetime.abort();
        return catalog({ ...plugin, enabled: false });
      });
    }
    close.mockImplementationOnce(() => {
      closeStarted.resolve();
      return closed.promise;
    });
    const change = { group: "plugins", key: row.key, action: "disable" } as const;
    const done = manager.change(change).then(
      () => true,
      () => false,
    );
    try {
      await expect(manager.change(change)).rejects.toThrow();
      written.resolve(
        failure === "overridden"
          ? { ...writeReceipt, status: "okOverridden" }
          : failure === "missing"
            ? { status: "ok" }
            : writeReceipt,
      );
      await closeStarted.promise;
      await expect(withResourceWrite(async () => {})).rejects.toThrow();
    } finally {
      closed.resolve();
      await manager.drainToggles();
    }
    await expect(done).resolves.toBe(false);
  },
);

test("window drain waits for a toggle still connecting after the window aborts", async () => {
  const { plugin } = toggleFixture();
  const lifetime = new AbortController();
  const manager = resourceManager(".", () => undefined, lifetime.signal);
  const row = (await manager.list({ group: "plugins" })).entries.find(
    ({ source }) => source === plugin.id,
  )!;
  await manager.drainReads();
  const connected = Promise.withResolvers<{ request: typeof request; close: typeof close }>();
  connect.mockImplementationOnce(() => connected.promise);
  request.mockClear();
  const toggle = manager.change({ group: "plugins", key: row.key, action: "disable" });
  const handled = expect(toggle).rejects.toThrow();
  lifetime.abort();
  let drained = false;
  const shutdown = manager.drainToggles().then(() => {
    drained = true;
  });
  try {
    await Promise.resolve();
    expect(drained).toBe(false);
  } finally {
    connected.reject(Error("aborted"));
    await shutdown;
    await handled;
  }
  expect(request).not.toHaveBeenCalled();
});

test("a successful write reply alone cannot acknowledge a toggle or admit a waiter", async () => {
  const { plugin, catalog } = toggleFixture();
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const row = (await manager.list({ group: "plugins" })).entries.find(
    ({ source }) => source === plugin.id,
  )!;
  await manager.drainReads();
  close.mockClear();
  const readback = Promise.withResolvers<ReturnType<typeof catalog>>();
  const reading = Promise.withResolvers<void>();
  request
    .mockResolvedValueOnce(catalog({ ...plugin }))
    .mockResolvedValueOnce(writeReceipt)
    .mockImplementationOnce(() => {
      reading.resolve();
      return readback.promise;
    });
  const toggle = manager.change({ group: "plugins", key: row.key, action: "disable" });
  try {
    await reading.promise;
    expect(close).not.toHaveBeenCalled();
    await expect(
      manager.change({ group: "plugins", key: row.key, action: "enable" }),
    ).rejects.toThrow();
  } finally {
    readback.resolve(catalog({ ...plugin, enabled: false }));
    await toggle;
    await manager.drainToggles();
  }
  expect(close).toHaveBeenCalledOnce();
});

test("uninstall still waits for its server to close", async () => {
  const { plugin, catalog } = toggleFixture();
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const row = (await manager.list({ group: "plugins" })).entries.find(
    ({ source }) => source === plugin.id,
  )!;
  await manager.drainReads();
  request.mockResolvedValueOnce(catalog()).mockResolvedValueOnce({});
  const closing = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  close.mockImplementationOnce(() => {
    started.resolve();
    return closing.promise;
  });
  let settled = false;
  const uninstall = manager
    .change({ group: "plugins", key: row.key, action: "uninstall" })
    .then(() => {
      settled = true;
    });
  try {
    await started.promise;
    expect(settled).toBe(false);
  } finally {
    closing.resolve();
    await uninstall;
  }
  expect(settled).toBe(true);
});

test("late teardown failure is contained and frees the global write lock", async () => {
  const { plugin } = toggleFixture();
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const row = (await manager.list({ group: "plugins" })).entries.find(
    ({ source }) => source === plugin.id,
  )!;
  await manager.drainReads();
  const closed = Promise.withResolvers<void>();
  close.mockImplementationOnce(() => closed.promise);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await manager.change({ group: "plugins", key: row.key, action: "disable" });
    closed.reject(Error("sensitive test payload"));
    await manager.drainToggles();
    expect(warn.mock.calls).toEqual([["Plugin toggle server cleanup failed"]]);
    await expect(withResourceWrite(async () => true)).resolves.toBe(true);
  } finally {
    closed.resolve();
    await manager.drainToggles();
    warn.mockRestore();
  }
});

test("plugin detail reads only fresh owned SKILL.md identities, including duplicate names", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-browse-")));
  try {
    const market = join(root, "marketplace.json");
    const path = (name: string) => join(root, name, "SKILL.md");
    for (const name of ["one", "two", "outside"]) {
      mkdirSync(join(root, name));
      writeFileSync(path(name), "# " + name);
    }
    const plugin = {
      name: "sample",
      id: "sample@fixture",
      installed: true,
      enabled: true,
      availability: "AVAILABLE",
    };
    const owner = { ...plugin, id: "other@fixture", name: "other" };
    let paths = [path("one"), path("two")];
    let marketPath = market;
    request.mockImplementation(async (method: string, args: { pluginName?: string }) => {
      if (method === "plugin/installed" || method === "plugin/list")
        return {
          marketplaces: [{ name: "fixture", path: marketPath, plugins: [plugin, owner] }],
          marketplaceLoadErrors: [],
        };
      if (method === "skills/list")
        return {
          data: [
            {
              cwd: root,
              errors: [],
              skills: paths.map((path) => ({ name: "Same", path, enabled: true })),
            },
          ],
        };
      if (method !== "plugin/read") throw new Error(method);
      const primary = args.pluginName === plugin.name;
      return {
        plugin: {
          summary: primary ? plugin : owner,
          marketplaceName: "fixture",
          marketplacePath: marketPath,
          description: "Synthetic plugin",
          skills: (primary ? paths : [path("outside")]).map((path) => ({
            name: "Same",
            path,
            enabled: true,
            description: "Synthetic skill",
          })),
        },
      };
    });
    const manager = resourceManager(root, () => root, new AbortController().signal);
    const { entries } = await manager.list({ group: "plugins" });
    const group = "plugins" as const;
    const key = entries.find((row) => row.source === plugin.id)!.key;
    const detail = await manager.browse({ group, key });
    if (detail.kind !== "plugin") throw new Error("Expected plugin");
    const [first, second] = detail.skills;
    expect(detail.skills.map((row) => row.name)).toEqual(["Same", "Same"]);
    expect(first!.id).not.toBe(second!.id);
    expect(JSON.stringify(detail)).not.toContain(JSON.stringify(root).slice(1, -1));
    expect(await manager.browse({ group, key, skill: first!.id })).toEqual({
      kind: "skill",
      name: "Same",
      markdown: "# one",
    });
    expect(await manager.browse({ group, key, skill: second!.id })).toEqual({
      kind: "skill",
      name: "Same",
      markdown: "# two",
    });
    await expect(
      manager.browse({
        group,
        key: entries.find((row) => row.source === owner.id)!.key,
        skill: first!.id,
      }),
    ).rejects.toThrow();
    await expect(manager.browse({ group, key, skill: path("outside") })).rejects.toThrow();
    const signal = new AbortController().signal;
    const composer = await readComposerResources("plugins", root, request);
    const bound = composer.inputs.find((input) => input.name === plugin.name)!;
    await expect(
      browseComposerResource(bound, root, undefined, signal, first!.id),
    ).resolves.toEqual({
      kind: "skill",
      name: "Same",
      markdown: "# one",
    });
    marketPath = join(root, "replacement-marketplace.json");
    await expect(browseComposerResource(bound, root, undefined, signal)).rejects.toThrow();
    marketPath = market;
    await expect(
      browseComposerResource(
        { kind: "skills", name: "Same", path: path("two") },
        root,
        undefined,
        signal,
      ),
    ).resolves.toEqual({
      kind: "skill",
      name: "Same",
      markdown: "# two",
    });
    await expect(
      browseComposerResource(
        { kind: "skills", name: "Same", path: path("outside") },
        root,
        undefined,
        signal,
      ),
    ).rejects.toThrow();

    paths = [path("two")];
    await expect(manager.browse({ group, key, skill: first!.id })).rejects.toThrow();
    rmSync(path("two"));
    linkSync(path("outside"), path("two"));
    await expect(manager.browse({ group, key, skill: second!.id })).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("remote plugin skill browse forwards only the catalog service ID and owned skill name", async () => {
  const market = "workspace-fixture";
  const plugin = {
    name: "synthetic",
    id: "synthetic@fixture-remote",
    installed: false,
    enabled: false,
    remotePluginId: "p~fixture",
    availability: "AVAILABLE",
    installPolicy: "AVAILABLE",
  };
  let skills = ["remote-review"];
  request.mockClear();
  request.mockImplementation(async (method: string) => {
    if (method === "plugin/list")
      return { marketplaces: [{ name: market, path: null, plugins: [plugin] }] };
    if (method === "plugin/read")
      return {
        plugin: {
          summary: plugin,
          marketplaceName: market,
          marketplacePath: null,
          skills: skills.map((name) => ({ name, enabled: true, path: null })),
        },
      };
    if (method === "plugin/skill/read") return { contents: "# Service fixture" };
    throw Error(method);
  });
  const manager = resourceManager(".", () => undefined, new AbortController().signal);
  const group = "market" as const;
  const key = (await manager.list({ group })).entries.find((row) => row.source === plugin.id)!.key;
  const detail = await manager.browse({ group, key });
  if (detail.kind !== "plugin") throw new Error();
  const skill = detail.skills[0]!.id;
  expect(request).toHaveBeenCalledWith("plugin/read", {
    remoteMarketplaceName: market,
    pluginName: plugin.remotePluginId,
  });
  await expect(manager.browse({ group, key, skill })).resolves.toEqual({
    kind: "skill",
    name: "remote-review",
    markdown: "# Service fixture",
  });
  expect(request).toHaveBeenLastCalledWith("plugin/skill/read", {
    remoteMarketplaceName: market,
    remotePluginId: plugin.remotePluginId,
    skillName: "remote-review",
  });
  skills = ["remote-review", "remote-review"];
  await expect(manager.browse({ group, key, skill })).rejects.toThrow();
  await expect(manager.browse({ group, key, skill: "remote-review" })).rejects.toThrow();
  expect(request.mock.calls.filter(([method]) => method === "plugin/skill/read")).toHaveLength(1);
});
