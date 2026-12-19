import { resolve } from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import {
  createComposerResourceHandles,
  invalidateUserComposerInventory,
  readComposerResources,
} from "@host/codex/resources/composerResources.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createWorkspaceDiscovery } from "@host/workspace/projects/composerDiscovery.ts";
vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const cwd = resolve(".");
test("discovery exposes the package composer icon as image data and ignores paths outside the package", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "codexbun-icon-"));
  try {
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2k0AAAAASUVORK5CYII=",
      "base64",
    );
    const path = resolve(root, "icon.png");
    await writeFile(path, bytes);
    const get = async (source: string) => {
      const catalog = await readComposerResources("plugins", cwd, async () => ({
        marketplaceLoadErrors: [],
        marketplaces: [
          {
            name: "test",
            path: resolve(root, "market.json"),
            plugins: [
              {
                name: "demo",
                id: "demo@test",
                installed: true,
                enabled: true,
                availability: "AVAILABLE",
                source: { type: "local", path: source },
                interface: {
                  composerIcon: path,
                  displayName: "Demo",
                  shortDescription: "Edit\nfiles",
                },
              },
            ],
          },
        ],
      }));
      return createComposerResourceHandles().expose(cwd, catalog).references![0];
    };
    expect((await get(root)).presentation).toEqual({
      displayName: "Demo",
      shortDescription: "Edit files",
      source: "discovered",
      icon: "data:image/png;base64," + bytes.toString("base64"),
    });
    expect((await get(cwd)).presentation).toEqual({
      displayName: "Demo",
      shortDescription: "Edit files",
      source: "discovered",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
const entry = (name: string) => ({
  name,
  enabled: true,
  path: "private",
  dependencies: { secrets: true },
});
const app = (name: string) => ({
  name,
  id: "opaque",
  isAccessible: true,
  isEnabled: true,
  installUrl: "private",
});
test("skill rows must belong to the sole requested cwd; only enabled safe names escape", async () => {
  const skills = [
    entry("Outline"),
    entry("Outline"),
    entry("secret/path"),
    { ...entry("Disabled"), enabled: false },
  ];
  const row = { cwd, skills, errors: [{ message: "private error" }] };
  const request = vi.fn().mockResolvedValue({ data: [row] });
  expect((await readComposerResources("skills", cwd, request)).list).toEqual({
    names: ["Outline"],
    partial: true,
  });
  expect(request.mock.calls).toEqual([["skills/list", { cwds: [cwd], forceReload: false }]]);
  for (const data of [[], [row, row], [{ ...row, cwd: "elsewhere" }], [{ ...row, errors: null }]])
    await expect(
      readComposerResources("skills", cwd, vi.fn().mockResolvedValue({ data })),
    ).rejects.toThrow();
  const large = {
    ...row,
    errors: [],
    skills: Array.from({ length: 300 }, (_, i) => entry(`Skill ${i}`)),
  };
  const result = await readComposerResources(
    "skills",
    cwd,
    vi.fn().mockResolvedValue({ data: [large] }),
  );
  expect(result.list.names).toHaveLength(80);
  expect(result.list.partial).toBe(true);
});
test("apps follow bounded opaque cursors and require accessibility AND enabled without leaking metadata", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      data: [app("A"), { ...app("B"), isEnabled: false }, { ...app("C"), isAccessible: false }],
      nextCursor: "next:+/=",
    })
    .mockResolvedValueOnce({ data: [app("A"), app("Z")], nextCursor: null });
  expect((await readComposerResources("apps", cwd, request)).list).toEqual({
    names: ["A", "Z"],
    partial: false,
  });
  expect(request.mock.calls).toEqual([
    ["app/list", { limit: 40, forceRefetch: false }],
    ["app/list", { limit: 40, forceRefetch: false, cursor: "next:+/=" }],
  ]);
  for (const page of [
    { data: [], nextCursor: "loop" },
    { data: [], nextCursor: 1 },
    { data: Array.from({ length: 41 }), nextCursor: null },
  ])
    await expect(
      readComposerResources("apps", cwd, vi.fn().mockResolvedValue(page)),
    ).rejects.toThrow();
  let i = 0;
  const pages = vi.fn(async () => ({ data: [], nextCursor: String(++i) }));
  expect((await readComposerResources("apps", cwd, pages)).list).toEqual({
    names: [],
    partial: true,
  });
  expect(pages).toHaveBeenCalledTimes(4);
});
test("plugins use one local catalog; only unique, installed and enabled IDs can be attached", async () => {
  const plugin = (name: string, marketplace = "qa-market") => ({
    name,
    id: `${name}@${marketplace}`,
    installed: true,
    enabled: true,
    availability: "AVAILABLE",
    interface: { displayName: "untrusted display title" },
    source: { path: "private plugin path" },
  });
  const marketplace = (name: string, plugins: unknown[]) => ({
    name,
    path: resolve(cwd, name, ".agents/plugins/marketplace.json"),
    plugins,
  });
  const page = {
    marketplaces: [
      marketplace("qa-market", [
        plugin("qa.demo"),
        { ...plugin("not-installed"), installed: false },
        { ...plugin("disabled"), enabled: false },
        { ...plugin("admin-disabled"), availability: "DISABLED_BY_ADMIN" },
        plugin("duplicate"),
      ]),
      marketplace("other-market", [plugin("Duplicate", "other-market")]),
    ],
    marketplaceLoadErrors: [],
    featuredPluginIds: ["untrusted featured identity"],
  };
  const request = vi.fn().mockResolvedValue(page);
  const found = await readComposerResources("plugins", cwd, request);
  expect(found).toStrictEqual({
    list: { names: ["qa.demo", "duplicate", "Duplicate"], partial: false },
    inputs: [{ kind: "plugins", name: "qa.demo", path: "plugin://qa.demo@qa-market" }],
    presentations: new Map([
      [
        "plugin://qa.demo@qa-market",
        { displayName: "untrusted display title", source: "discovered" },
      ],
    ]),
  });
  expect(request.mock.calls).toEqual([
    ["plugin/list", { cwds: [cwd], marketplaceKinds: ["local"] }],
  ]);
  const official = "openai-primary-runtime";
  const builtin = await readComposerResources(
    "plugins",
    cwd,
    vi.fn().mockResolvedValue({
      marketplaces: [
        marketplace(official, [
          plugin("documents", official),
          { ...plugin("pdf", official), installed: false },
          { ...plugin("presentations", official), enabled: false },
        ]),
        marketplace("other-market", [plugin("computer-use", "other-market")]),
      ],
      marketplaceLoadErrors: [],
    }),
  );
  const exposed = createComposerResourceHandles().expose(cwd, builtin);
  expect(exposed.builtinPlugins).toEqual({
    "documents@openai-primary-runtime": "installed",
    "pdf@openai-primary-runtime": "not-installed",
    "presentations@openai-primary-runtime": "disabled",
  });
  expect(exposed.references?.map((ref) => ref.builtinPluginId)).toEqual([
    "documents@openai-primary-runtime",
  ]);
  for (const bad of [
    { ...page, marketplaceLoadErrors: [{ message: "private" }] },
    { ...page, marketplaces: [...page.marketplaces, {}] },
    { ...page, marketplaces: [...page.marketplaces, { ...page.marketplaces[0], path: null }] },
    { ...page, marketplaces: [...page.marketplaces, ...Array(64).fill(page.marketplaces[0])] },
    {
      ...page,
      marketplaces: [
        ...page.marketplaces,
        marketplace("qa-market", Array(257).fill({ ...plugin("not-installed"), installed: false })),
      ],
    },
    ...[
      { ...plugin("different-market"), id: "different-market@other-market" },
      plugin("qa..demo"),
      { ...plugin("bare"), id: "bare" },
      { ...plugin("query"), id: "query@qa-market?app=com.example" },
      { ...plugin("missing-enable"), enabled: undefined },
      { ...plugin("unknown-availability"), availability: "ENABLED" },
    ].map((row) => ({
      ...page,
      marketplaces: [...page.marketplaces, marketplace("qa-market", [row])],
    })),
  ]) {
    request.mockResolvedValue(bad);
    expect(await readComposerResources("plugins", cwd, request)).toMatchObject({
      list: { partial: true },
      inputs: [],
    });
  }
  request.mockResolvedValue({ data: page.marketplaces });
  await expect(readComposerResources("plugins", cwd, request)).rejects.toThrow();
});

test.each(["installed-first", "not-installed-first", "incomplete"])(
  "composer reports only verified curated states (%s)",
  async (scenario) => {
    const word = {
      name: "word",
      id: "word@codexbun-office",
      installed: true,
      enabled: true,
      availability: "AVAILABLE",
    };
    const office = (source: string, installed: boolean) => ({
      name: "codexbun-office",
      path: resolve(cwd, source, "marketplace.json"),
      plugins: [{ ...word, installed }],
    });
    const runtime = {
      name: "openai-primary-runtime",
      path: resolve(cwd, "runtime", "marketplace.json"),
      plugins: [{ ...word, name: "pdf", id: "pdf@openai-primary-runtime" }],
    };
    const incomplete = scenario === "incomplete";
    const observed = office("direct", true);
    const another = office("checkout", false);
    const marketplaces = incomplete
      ? [observed, runtime]
      : scenario === "installed-first"
        ? [observed, another, runtime]
        : [another, observed, runtime];
    const catalog = await readComposerResources("plugins", cwd, async () => ({
      marketplaces,
      marketplaceLoadErrors: incomplete ? [{ message: "one marketplace could not be read" }] : [],
    }));
    const list = createComposerResourceHandles().expose(cwd, catalog);
    expect(list.builtinPlugins).toEqual(
      incomplete ? undefined : { "pdf@openai-primary-runtime": "installed" },
    );
    expect(list.partial).toBe(true);
    expect(list.references?.map(({ builtinPluginId }) => builtinPluginId)).toEqual(
      incomplete ? undefined : ["pdf@openai-primary-runtime"],
    );
  },
);

test("stale discovery cannot publish to another project; failures sanitized, connections closed", async () => {
  const host = createWindowWorkspace(
    vi
      .fn()
      .mockResolvedValueOnce([cwd])
      .mockResolvedValueOnce([resolve("other")]),
  );
  const scope = { workspacePath: cwd, kind: "skills" as const };
  const open = vi.mocked(openAppServer);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<{ data: unknown[] }>();
  const close = vi.fn(async () => {});
  await expect(host.listComposerResources(scope)).rejects.toThrow();
  await host.selectWorkspace();
  await expect(host.listComposerResources({ ...scope, workspacePath: "wrong" })).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  open.mockResolvedValueOnce({ request: vi.fn().mockRejectedValue(new Error("secret")), close });
  await expect(host.listComposerResources(scope)).rejects.toThrow(/^无法读取当前项目的资源目录。$/);
  open.mockResolvedValueOnce({
    request: async () => {
      started.resolve();
      return gate.promise;
    },
    close,
  });
  const stale = expect(host.listComposerResources(scope)).rejects.toThrow(
    /^无法读取当前项目的资源目录。$/,
  );
  await started.promise;
  const switching = host.selectWorkspace();
  await vi.waitFor(() => expect(open.mock.lastCall?.[0].signal?.aborted).toBe(true));
  gate.resolve({ data: [{ cwd, skills: [entry("stale")], errors: [] }] });
  await stale;
  await switching;
  expect(close).toHaveBeenCalledTimes(2);
  await host.close();
});

test("delivers the resource list before engine shutdown, then joins cleanup on window close", async () => {
  const host = createWindowWorkspace(async () => [cwd]);
  const stopped = Promise.withResolvers<void>();
  vi.mocked(openAppServer).mockResolvedValueOnce({
    request: vi.fn().mockResolvedValue({ data: [{ cwd, skills: [entry("Outline")], errors: [] }] }),
    close: () => stopped.promise,
  });
  try {
    await host.selectWorkspace();
    const list = await host.listComposerResources({ workspacePath: cwd, kind: "skills" });
    expect(list.names).toEqual(["Outline"]);
    let closed = false;
    const closing = host.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closed).toBe(false);
    stopped.resolve();
    await closing;
  } finally {
    stopped.resolve();
  }
});

test("global handles resolve across projects while local entries and expired handles remain scoped", () => {
  let time = 0;
  const handles = createComposerResourceHandles(() => time);
  const input = {
    kind: "skills" as const,
    name: "Review",
    path: resolve("skills", "review", "SKILL.md"),
  };
  const catalog = { list: { names: ["Review"], partial: false }, inputs: [input] };
  const global = handles.expose(null, catalog).references![0].handle;
  const local = handles.expose("project-a", catalog).references![0].handle;
  expect(handles.resolve("project-a", [global])).toEqual([input]);
  expect(handles.resolve("project-b", [global])).toEqual([input]);
  expect(() => handles.resolve("project-b", [local])).toThrow();
  time += 16 * 60_000;
  expect(() => handles.resolve("project-b", [global])).toThrow();
});

test("concurrent workspaces share inventory reads and issue separate project-bound handles", async () => {
  invalidateUserComposerInventory();
  const handles = createComposerResourceHandles();
  const workspace = (path: string) => {
    const owner = { path, name: path };
    return createWorkspaceDiscovery({
      composerHandles: handles,
      store: { projectThreads: vi.fn() } as unknown as NonNullable<
        Parameters<typeof createWorkspaceDiscovery>[0]["store"]
      >,
      selectedProject: () => owner,
      selectedTarget: () => owner,
      assertProjectRoot: () => {},
      engineCwd: () => path,
    });
  };
  const firstPath = resolve("fixture-one");
  const secondPath = resolve("fixture-two");
  const first = workspace(firstPath);
  const second = workspace(secondPath);
  const open = vi.mocked(openAppServer);
  const before = open.mock.calls.length;
  const inventory = Promise.withResolvers<{ data: ReturnType<typeof app>[]; nextCursor: null }>();
  const request = vi.fn(() => inventory.promise);
  open.mockResolvedValue({ request, close: async () => {} });
  try {
    const kind = "apps" as const;
    const a = first.listComposerResources({ workspacePath: firstPath, kind });
    const b = second.listComposerResources({ workspacePath: secondPath, kind });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    inventory.resolve({ data: [app("Inventory fixture")], nextCursor: null });
    const [firstList, secondList] = await Promise.all([a, b]);
    expect(open.mock.calls.length - before).toBe(1);
    expect(open.mock.lastCall?.[0].workspace).toBe(homedir());
    const firstHandle = firstList.references![0].handle;
    const secondHandle = secondList.references![0].handle;
    expect(firstHandle).not.toBe(secondHandle);
    expect(handles.resolve(firstPath, [firstHandle])[0].name).toBe("Inventory fixture");
    expect(() => handles.resolve(secondPath, [firstHandle])).toThrow();
    await first.listComposerResources({ workspacePath: firstPath, kind });
    expect(request).toHaveBeenCalledTimes(1);
    invalidateUserComposerInventory();
    await second.listComposerResources({ workspacePath: secondPath, kind });
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await Promise.all([first.releaseCatalog(), second.releaseCatalog()]);
    invalidateUserComposerInventory();
    open.mockReset();
  }
});

test("skill suggestions share only the exact workspace and opening rechecks the engine", async () => {
  invalidateUserComposerInventory();
  const makeDiscovery = (path: string) => {
    const owner = { path, name: path };
    return createWorkspaceDiscovery({
      composerHandles: createComposerResourceHandles(),
      store: { projectThreads: vi.fn() } as unknown as NonNullable<
        Parameters<typeof createWorkspaceDiscovery>[0]["store"]
      >,
      selectedProject: () => owner,
      selectedTarget: () => owner,
      assertProjectRoot: () => {},
      engineCwd: () => path,
    });
  };
  const workspacePath = resolve("fixture-one");
  const otherPath = resolve("fixture-two");
  const first = makeDiscovery(workspacePath);
  const second = makeDiscovery(workspacePath);
  const other = makeDiscovery(otherPath);
  const open = vi.mocked(openAppServer);
  const request = vi.fn(
    async (
      _method: string,
      {
        cwds,
        forceReload,
      }: {
        cwds: string[];
        forceReload: boolean;
      },
    ) => ({
      data: cwds.map((cwd) => ({
        cwd,
        skills: forceReload ? [] : [{ ...entry("Review"), path: resolve(cwd, "SKILL.md") }],
        errors: [],
      })),
    }),
  );
  open.mockResolvedValue({
    request: request as Awaited<ReturnType<typeof openAppServer>>["request"],
    close: async () => {},
  });
  try {
    const scope = { workspacePath, kind: "skills" as const };
    const [a, b] = await Promise.all([
      first.listComposerResources(scope),
      second.listComposerResources(scope),
    ]);
    const handle = a.references![0].handle;
    expect(b.references![0].handle).not.toBe(handle);
    await first.listComposerResources(scope);
    await other.listComposerResources({ ...scope, workspacePath: otherPath });
    await expect(first.readComposerResourceTarget({ workspacePath, handle })).rejects.toThrow();
    invalidateUserComposerInventory();
    await second.listComposerResources(scope);
    expect(request.mock.calls).toEqual([
      ["skills/list", { cwds: [workspacePath], forceReload: false }],
      ["skills/list", { cwds: [otherPath], forceReload: false }],
      ["skills/list", { cwds: [workspacePath], forceReload: true }],
      ["skills/list", { cwds: [workspacePath], forceReload: false }],
    ]);
  } finally {
    await Promise.all([first.releaseCatalog(), second.releaseCatalog(), other.releaseCatalog()]);
    invalidateUserComposerInventory();
    open.mockReset();
  }
});
