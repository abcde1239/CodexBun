import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import {
  createComposerResourceHandles,
  invalidateUserComposerInventory,
} from "@host/codex/resources/composerResources.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createProjectChecks } from "@host/workspace/checks/checkEvidence.ts";
import { readProjectCheckHistory } from "@host/workspace/checks/projectCheckHistory.ts";
import type { ComposerResourceKind } from "@shared/composer/composerResources.ts";
import {
  CONTINUE_PROMPT,
  type DesktopConversationEvent,
  type SubmitMessage,
} from "@shared/conversation/conversation.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const first = "01988d12-eeaa-712e-84d3-9b5a591ffc01";
const resumed = "01988d12-eeaa-712e-84d3-9b5a591ffc02";
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  invalidateUserComposerInventory();
  vi.resetAllMocks();
});

async function fixture(
  selected: string | null = null,
  disabledPluginIds: unknown = [],
  createHost = createConcurrentWindowWorkspace,
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "resource-refs-")));
  const project = (name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    return realpathSync.native(path);
  };
  const cwd = project("project");
  const another = project("other-project");
  const store = createThreadStore(join(root, "store"));
  store.select(another);
  store.select(cwd);
  if (selected) store.bind(cwd, selected);
  const events: DesktopConversationEvent[] = [];
  let now = 0;
  const windows = new Set<ReturnType<typeof createConcurrentWindowWorkspace>>();
  const makeWindow = () => {
    const host = createHost(
      async () => [cwd],
      { onEvent() {} },
      (event) => events.push(event),
      store,
      join(root, "scratch"),
      undefined,
      undefined,
      undefined,
      createComposerResourceHandles(() => now),
    );
    windows.add(host);
    return host;
  };
  cleanup = async () => {
    await Promise.all([...windows].map((host) => host.close()));
    rmSync(root, { recursive: true, force: true });
  };
  const skill = (folder: string, name = "qa-catalog-plugin:qa-plugin-skill") => ({
    enabled: true,
    name,
    path: join(cwd, folder, "SKILL.md"),
  });
  const verified = skill("private-skill-directory");
  const calendar = {
    id: "connector_private_calendar",
    name: "Calendar",
    isAccessible: true,
    isEnabled: true,
  };
  const plugin = {
    id: "qa-demo@qa-market",
    name: "qa-demo",
    installed: true,
    enabled: true,
    availability: "AVAILABLE",
  };
  const marketplace = (name: string, plugins: unknown[]) => ({
    name,
    path: join(cwd, name, ".agents", "plugins", "marketplace.json"),
    plugins,
  });
  let marketplaces: unknown[] = [marketplace("qa-market", [plugin])];
  let updateDisabledIds: string[] | undefined;
  let skills: unknown[] = [verified];
  let apps: unknown[] = [calendar];
  let liveSkills: (() => Promise<unknown[]>) | undefined;
  let complete: ((interrupted?: boolean) => void) | undefined;
  let interruptedTail = false;
  let startError: Error | undefined;
  const requests: {
    purpose: string | undefined;
    method: string;
    params: Record<string, unknown>;
    connection: number;
  }[] = [];
  let connections = 0;
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    const connection = ++connections;
    const request = async (method: string, params: Record<string, unknown>) => {
      requests.push({ purpose: options.purpose, method, params, connection });
      const threadId = method === "thread/start" ? first : (params.threadId as string);
      if (method === "thread/start" || method === "thread/resume" || method === "thread/read")
        return {
          thread: {
            id: threadId,
            cwd: options.workspace,
            turns: interruptedTail
              ? [
                  {
                    id: "turn-1",
                    status: "interrupted",
                    itemsView: "full",
                    items: [
                      {
                        id: "history-user",
                        type: "userMessage",
                        content: [{ type: "text", text: "Use these" }],
                      },
                    ],
                  },
                ]
              : [],
            status: { type: "notLoaded" },
            ephemeral: params.ephemeral === true,
            archived: false,
          },
          cwd: options.workspace,
          disabledPluginIds,
          runtimeWorkspaceRoots: [options.workspace],
          approvalPolicy: "never",
          approvalsReviewer: "user",
          activePermissionProfile: null,
          sandbox: { type: "readOnly", networkAccess: false },
        };
      // A newly bound, empty conversation is absent from the engine's paged list.
      if (method === "thread/list") return { data: [], nextCursor: null };
      if (method === "skills/list")
        return {
          data: [
            {
              cwd: options.workspace,
              errors: [],
              skills: options.purpose ? skills : await (liveSkills?.() ?? skills),
            },
          ],
        };
      if (method === "app/list") return { data: apps, nextCursor: null };
      if (method === "plugin/list") {
        if (!options.purpose && updateDisabledIds)
          options.onNotification({
            method: "thread/settings/updated",
            params: {
              threadId: selected ?? first,
              threadSettings: { disabledPluginIds: updateDisabledIds },
            },
          });
        return { marketplaces, marketplaceLoadErrors: [] };
      }
      if (method === "turn/start") {
        if (startError) throw startError;
        complete = (interrupted = false) => {
          if (interrupted) {
            interruptedTail = true;
            const startedTurn = { id: "turn-1", status: "inProgress" as const, items: [] };
            options.onNotification({
              method: "turn/started",
              params: { threadId, turn: startedTurn },
            });
            options.onNotification({
              method: "rawResponseItem/completed",
              params: {
                threadId,
                turnId: "turn-1",
                item: {
                  type: "message",
                  role: "user",
                  content: [{ type: "input_text", text: "Use these" }],
                },
              },
            });
          }
          const completedTurn = {
            id: "turn-1",
            status: interrupted ? ("interrupted" as const) : ("completed" as const),
            items: [],
          };
          options.onNotification({
            method: "turn/completed",
            params: { threadId, turn: completedTurn },
          });
        };
        return { turn: { id: "turn-1" } };
      }
      throw new Error(`Unexpected request ${method}`);
    };
    return { request, close: async () => {} } as Awaited<ReturnType<typeof openAppServer>>;
  });
  const host = makeWindow();
  await host.getConversationHistory({ workspacePath: cwd });
  const list = (kind: ComposerResourceKind = "skills") =>
    host.listComposerResources({ workspacePath: cwd, kind });
  const handles = async () => (await list()).references!.map(({ handle }) => handle);
  const submit = (resourceHandles: string[], input: Partial<SubmitMessage> = {}) =>
    host.submitMessage({
      workspacePath: cwd,
      requestId: "explicit",
      expectedThreadId: selected,
      text: "Use these",
      resourceHandles,
      ...input,
    });
  const waitForEvent = (type: DesktopConversationEvent["event"]["type"]) =>
    vi.waitFor(() =>
      expect(
        events.find((event) => event.requestId === "explicit" && event.event.type === type),
      ).toBeDefined(),
    );
  return {
    cwd,
    another,
    store,
    host,
    makeWindow,
    list,
    submit,
    handles,
    requests,
    events,
    skill,
    verified,
    calendar,
    plugin,
    marketplace,
    waitForEvent,
    updateDisabledIdsDuringLiveListing(value: string[]) {
      updateDisabledIds = value;
    },
    setPluginMarketplaces(value: unknown[]) {
      marketplaces = value;
    },
    setSkills(value: unknown[]) {
      skills = value;
    },
    setApps(value: unknown[]) {
      apps = value;
    },
    setLiveSkills(value: () => Promise<unknown[]>) {
      liveSkills = value;
    },
    setStartError(value: Error) {
      startError = value;
    },
    expire() {
      now += 15 * 60_000;
    },
    complete(interrupted?: boolean) {
      complete?.(interrupted);
    },
  };
}

test("typed resource input is not a recovery source even if live and persisted text elide the references", async () => {
  const sourceIdle = Promise.withResolvers<void>();
  const f = await fixture(null, [], (pickDirectory, options, ...args) => {
    const projectChecks = options?.projectChecks ?? createProjectChecks();
    const host = createWindowWorkspace(
      pickDirectory,
      { onEvent() {}, ...options, projectChecks },
      ...args,
    );
    host.concurrency.onIdle(sourceIdle.resolve);
    return {
      ...host,
      readLoadedExecution: host.concurrency.readLoadedExecution,
      readProjectCheckHistory: (...request) => readProjectCheckHistory(projectChecks, ...request),
    };
  });
  const handles = [
    ...(await f.handles()),
    ...(await f.list("apps")).references!.map(({ handle }) => handle),
    ...(await f.list("plugins")).references!.map(({ handle }) => handle),
  ];
  f.submit(handles);
  await f.waitForEvent("turn");
  f.complete(true);
  await f.waitForEvent("interrupted");
  await sourceIdle.promise;
  f.host.submitMessage({
    workspacePath: f.cwd,
    requestId: "continue",
    text: CONTINUE_PROMPT,
    expectedThreadId: first,
    continueFromTurnId: "turn-1",
  });
  await vi.waitFor(() =>
    expect(f.events.at(-1)).toMatchObject({
      requestId: "continue",
      event: { type: "error", message: expect.stringMatching(/无法确认上一回合/) },
    }),
  );
  expect(f.requests.filter(({ method }) => method === "turn/start")).toHaveLength(1);
  expect(f.requests.at(-1)?.method).toBe("thread/read");
  expect(() => f.store.claimContinuation(first, "turn-1")).not.toThrow();
});

test.each([null, resumed])(
  "validates typed Skill, App and Plugin on the loaded connection for selected thread %s",
  async (selected) => {
    const f = await fixture(selected);
    const apps = await f.list("apps");
    const plugins = await f.list("plugins");
    const skills = await f.list();
    expect(skills.references).toEqual([
      {
        name: f.verified.name,
        kind: "skills",
        handle: expect.stringMatching(/^[a-f0-9]{48}$/),
        presentation: { source: "discovered" },
      },
    ]);
    expect(apps.references).toEqual([
      {
        name: "Calendar",
        kind: "apps",
        handle: expect.stringMatching(/^[a-f0-9]{48}$/),
        presentation: { source: "discovered" },
      },
    ]);
    expect(plugins.references).toEqual([
      {
        name: "qa-demo",
        kind: "plugins",
        handle: expect.stringMatching(/^[a-f0-9]{48}$/),
        presentation: { source: "discovered" },
      },
    ]);
    expect(JSON.stringify({ apps, skills, plugins })).not.toContain(f.verified.path);
    expect(JSON.stringify({ apps, skills, plugins })).not.toContain(f.calendar.id);
    expect(JSON.stringify({ apps, skills, plugins })).not.toContain(f.plugin.id);
    expect(
      f.submit([
        skills.references![0].handle,
        apps.references![0].handle,
        plugins.references![0].handle,
      ]),
    ).toEqual({ requestId: "explicit" });
    await f.waitForEvent("turn");
    const loaded = f.requests.find(({ method }) => method === "turn/start")!;
    const threadId = selected ?? first;
    expect(
      f.requests
        .filter(({ connection }) => connection === loaded.connection)
        .map(({ method, params }) => [method, params]),
    ).toEqual([
      [
        selected ? "thread/resume" : "thread/start",
        expect.objectContaining(selected ? { threadId } : { cwd: f.cwd }),
      ],
      ["skills/list", { cwds: [f.cwd], forceReload: true }],
      ["app/list", { threadId, limit: 160, forceRefetch: true }],
      ["plugin/list", { cwds: [f.cwd], marketplaceKinds: ["local"] }],
      [
        "turn/start",
        {
          threadId,
          input: [
            { type: "text", text: "Use these", text_elements: [] },
            { type: "skill", name: f.verified.name, path: f.verified.path },
            { type: "mention", name: "Calendar", path: `app://${f.calendar.id}` },
            { type: "mention", name: "qa-demo", path: `plugin://${f.plugin.id}` },
          ],
          additionalContext: {
            "codexbun-clarify": {
              kind: "application",
              value: expect.stringMatching(
                selected
                  ? /available question interface.*does not grant approvals/i
                  : /call clarify.*does not grant approvals/i,
              ),
            },
          },
        },
      ],
    ]);
    f.complete();
    await f.waitForEvent("completed");
  },
);

test("round-trips inline references at UTF-16 positions through full and text-only Codex history", async () => {
  const f = await fixture();
  const plugin = (await f.list("plugins")).references![0]!;
  const app = (await f.list("apps")).references![0]!;
  const text = "🐰请使用打开网页";
  for (const offsets of [[1, 2], [-1, 0], [99, 0], [0]]) {
    expect(() => f.submit([plugin.handle, app.handle], { text, resourceOffsets: offsets })).toThrow(
      /引用/,
    );
  }
  f.submit([plugin.handle, app.handle], { text, resourceOffsets: [5, 5] });
  await f.waitForEvent("turn");
  const content = f.requests.find(({ method }) => method === "turn/start")!.params
    .input as unknown[];
  expect(content).toEqual([
    {
      type: "text",
      text: "🐰请使用@qa-demo@Calendar打开网页",
      text_elements: [
        { byteRange: { start: 13, end: 21 }, placeholder: "插件：@qa-demo" },
        { byteRange: { start: 21, end: 30 }, placeholder: "应用：@Calendar" },
      ],
    },
    { type: "mention", name: plugin.name, path: `plugin://${f.plugin.id}` },
    { type: "mention", name: app.name, path: `app://${f.calendar.id}` },
  ]);
  for (const items of [content, content.slice(0, 1)]) {
    const [turn] = readHistory(first, [
      { id: "turn-1", items: [{ type: "userMessage", id: "user", content: items }] },
    ]);
    expect(turn.prompt).toBe("🐰请使用@qa-demo@Calendar打开网页");
    expect(turn.resourceLabels).toEqual([
      { kind: "plugins", name: plugin.name, start: 5 },
      { kind: "apps", name: app.name, start: 13 },
    ]);
  }
  f.complete();
  await f.waitForEvent("completed");
});

test("catalog attaches only enabled, qualified Skill names with trusted paths and no ambiguity", async () => {
  const f = await fixture();
  f.setSkills([
    f.verified,
    { ...f.skill("disabled", "acme:disabled"), enabled: false },
    { ...f.skill("bad", "acme:relative"), path: "relative/SKILL.md" },
    f.skill("drive", "C:relative"),
    f.skill("uri", "https://evil"),
    f.skill("bare-uri", "file:evil"),
    f.skill("multi", "acme:foo:bar"),
    f.skill("ignorable", "Invisible\uFE0F"),
    f.skill("qualified-ignorable", "acme:invisible\uFE0F"),
    { ...f.skill("other", "acme:wrong-file"), path: join(f.cwd, "README.md") },
    f.skill("duplicate1", "Duplicate"),
    f.skill("duplicate2", "duplicate"),
    f.skill("same-id", "First"),
    f.skill("same-id", "Second"),
  ]);
  const catalog = await f.list();
  expect(catalog.names).toEqual([f.verified.name, "Duplicate", "duplicate", "First", "Second"]);
  expect(catalog.references?.map(({ name }) => name)).toEqual([f.verified.name]);
  expect(catalog.partial).toBe(true);
  expect(f.requests.map(({ method }) => method)).toEqual(["skills/list"]);
});

test.each([
  "replaced-skill",
  "ambiguous-skill",
  "disabled-app",
  "replaced-app",
  "disabled-plugin",
  "uninstalled-plugin",
  "replaced-plugin",
])("rejects %s with a scoped pre-turn error, without binding a blank chat", async (change) => {
  const f = await fixture();
  const handles = [
    ...(await f.handles()),
    ...(await f.list("apps")).references!.map(({ handle }) => handle),
    ...(await f.list("plugins")).references!.map(({ handle }) => handle),
  ];
  if (change === "replaced-skill") f.setSkills([f.skill("replacement")]);
  if (change === "ambiguous-skill") f.setSkills([f.verified, f.skill("duplicate")]);
  if (change === "disabled-app") f.setApps([{ ...f.calendar, isEnabled: false }]);
  if (change === "replaced-app") f.setApps([{ ...f.calendar, id: "replacement" }]);
  if (change === "disabled-plugin")
    f.setPluginMarketplaces([f.marketplace("qa-market", [{ ...f.plugin, enabled: false }])]);
  if (change === "uninstalled-plugin")
    f.setPluginMarketplaces([f.marketplace("qa-market", [{ ...f.plugin, installed: false }])]);
  if (change === "replaced-plugin")
    f.setPluginMarketplaces([
      f.marketplace("other-market", [{ ...f.plugin, id: "qa-demo@other-market" }]),
    ]);
  expect(f.submit(handles)).toEqual({ requestId: "explicit" });
  await f.waitForEvent("error");
  expect(f.events).toEqual([
    {
      workspacePath: f.cwd,
      requestId: "explicit",
      event: { type: "error", message: "资源引用已失效或无法验证，未发送消息。请重新选择资源。" },
    },
  ]);
  expect(f.store.projectThreads(f.cwd).activeThreadId).toBeNull();
  expect(f.requests.some(({ method }) => method === "turn/start")).toBe(false);
});

test.each([[["qa-demo@qa-market"]], [null]])(
  "rejects a project-enabled plugin when thread exclusions disallow it or are unconfirmed: %j",
  async (disabledPluginIds) => {
    const f = await fixture(resumed, disabledPluginIds);
    const [{ handle }] = (await f.list("plugins")).references!;
    f.submit([handle]);
    await f.waitForEvent("error");
    expect(f.store.projectThreads(f.cwd).activeThreadId).toBe(resumed);
    expect(f.requests.map(({ method }) => method)).toContain("thread/resume");
    expect(f.requests.map(({ method }) => method)).not.toContain("turn/start");
  },
);

test("a same-thread exclusion update during catalog verification vetoes the turn start", async () => {
  const f = await fixture(resumed);
  const [{ handle }] = (await f.list("plugins")).references!;
  f.updateDisabledIdsDuringLiveListing([f.plugin.id]);
  f.submit([handle]);
  await f.waitForEvent("error");
  expect(f.requests.filter(({ purpose }) => !purpose).map(({ method }) => method)).toEqual([
    "thread/resume",
    "plugin/list",
  ]);
});

test("rejects bad, replayed-in-another-window, stale, or wrong-route handles before opening a turn connection", async () => {
  const f = await fixture();
  const [handle] = await f.handles();
  const other = f.makeWindow();
  await other.getConversationHistory({ workspacePath: f.cwd });
  const base = {
    workspacePath: f.cwd,
    resourceHandles: [handle],
    text: "use",
    requestId: "foreign",
    expectedThreadId: null,
  };
  expect(() => other.submitMessage(base)).toThrow(/失效/);
  for (const bad of [[f.verified.path], [handle, handle], ["a".repeat(48)], Array(9).fill(handle)])
    expect(() => f.submit(bad)).toThrow(/失效/);
  expect(() => f.submit([handle], { text: " " })).toThrow(/text or images/);
  expect(() => f.submit([handle], { expectedThreadId: undefined })).toThrow(/明确当前会话/);
  expect(() => f.submit([handle], { expectedThreadId: resumed })).toThrow(/会话已切换/);
  expect(() => f.submit([handle], { recoveredQueueId: "old" })).toThrow(/不支持引导/);
  expect(() => f.submit([handle], { continueFromTurnId: "old" })).toThrow(/不支持引导/);
  expect(() => f.submit([handle], { options: { collaborationMode: "plan" } })).toThrow(
    /普通主聊天/,
  );
  await expect(f.host.sendSideChat(base)).rejects.toThrow(/普通主聊天/);
  await f.host.openSavedProject({ workspacePath: f.another, threadId: null });
  await f.host.getConversationHistory({ workspacePath: f.another });
  expect(() => f.submit([handle], { workspacePath: f.another })).toThrow(/失效/);
  await f.host.openSavedProject({ workspacePath: f.cwd, threadId: null });
  await f.host.getConversationHistory({ workspacePath: f.cwd });
  f.expire();
  expect(() => f.submit([handle])).toThrow(/失效/);
  expect(f.requests.map(({ method }) => method)).toEqual(["skills/list"]);
});

test("while a verified reference turn is active, revalidate queued references and still reject steering", async () => {
  const f = await fixture();
  const resourceHandles = await f.handles();
  f.submit(resourceHandles);
  await f.waitForEvent("turn");
  const target = {
    workspacePath: f.cwd,
    requestId: "explicit",
    threadId: first,
    turnId: "turn-1",
    text: "follow up",
    resourceHandles,
  };
  expect(() =>
    f.host.queueMessage({ ...target, queuedRequestId: "bad", resourceOffsets: [999] }),
  ).toThrow();
  expect(f.host.queueMessage({ ...target, queuedRequestId: "queued" })).toEqual({
    queuedRequestId: "queued",
  });
  await expect(f.host.steerTurn(target)).rejects.toThrow(/不支持引导/);
  expect(() => f.submit(resourceHandles, { requestId: "busy", expectedThreadId: first })).toThrow(
    /already in progress/,
  );
  expect(
    f.requests.filter(({ method }) => method.startsWith("turn/")).map(({ method }) => method),
  ).toEqual(["turn/start"]);
  f.complete();
  await f.waitForEvent("completed");
  await vi.waitFor(() =>
    expect(f.requests.filter((r) => r.method === "turn/start")).toHaveLength(2),
  );
  const calls = f.requests.filter((r) => r.method === "turn/start");
  expect(JSON.stringify(calls[1].params)).toContain("qa-plugin-skill");
  f.complete();
});

test("a handle expiring during refresh cannot start a turn", async () => {
  const f = await fixture(resumed);
  const entered = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<unknown[]>();
  f.setLiveSkills(() => {
    entered.resolve();
    return refresh.promise;
  });
  f.submit(await f.handles());
  await entered.promise;
  f.expire();
  refresh.resolve([f.verified]);
  await f.waitForEvent("error");
  expect(f.requests.some(({ method }) => method === "turn/start")).toBe(false);
});

test("turn/start failure cannot leak the engine's echoed Skill path or trigger a fallback turn", async () => {
  const f = await fixture();
  f.setStartError(new Error(`Invalid resource: ${f.verified.path}`));
  f.submit(await f.handles());
  await f.waitForEvent("error");
  expect(JSON.stringify(f.events)).not.toContain(f.verified.path);
  expect(f.events.some(({ event }) => event.type === "turn")).toBe(false);
  expect(f.requests.filter(({ method }) => method === "turn/start")).toHaveLength(1);
});

test("a saved local chat and a project see the global plugin, with handles validated in the destination", async () => {
  const f = await fixture();
  f.store.bind(f.another, resumed);
  expect(await f.host.listChatDirectory()).toContainEqual(
    expect.objectContaining({ id: resumed, workspacePath: f.another }),
  );
  const project = await f.list("plugins");
  const local = await f.host.startLocalChat();
  await f.host.getConversationHistory({ workspacePath: local.path });
  const localList = await f.host.listComposerResources({
    workspacePath: local.path,
    kind: "plugins",
  });
  const ref = localList.references![0]!;
  expect(ref.name).toBe(project.references![0]!.name);
  const target = { workspacePath: local.path, permissionMode: "read-only" as const };
  expect(() => f.submit([project.references![0]!.handle], target)).toThrow(/引用/);
  f.submit([ref.handle], target);
  await f.waitForEvent("turn");
  expect(f.requests.findLast((row) => row.method === "turn/start")?.params.input).toContainEqual(
    expect.objectContaining({ type: "mention", name: ref.name }),
  );
});

test("resource links revalidate local handles and preview only a current skill or plugin", async () => {
  const f = await fixture();
  const open = (handle: string) =>
    f.host.readComposerResourceTarget({ workspacePath: f.cwd, handle });
  const [skill] = await f.handles();
  mkdirSync(dirname(f.verified.path));
  writeFileSync(f.verified.path, "# Local skill");
  const plugin = (await f.list("plugins")).references![0].handle;
  await expect(open(skill)).resolves.toEqual({
    kind: "skill",
    name: f.verified.name,
    markdown: "# Local skill",
  });
  await expect(open(plugin)).resolves.toEqual({ kind: "plugin", pluginId: f.plugin.id });
  const app = (await f.list("apps")).references![0].handle;
  for (const invalid of [f.verified.path, app]) await expect(open(invalid)).rejects.toThrow();
  writeFileSync(f.verified.path, "x".repeat(128 * 1024 + 1));
  await expect(open(skill)).rejects.toThrow();
  f.setPluginMarketplaces([]);
  await expect(open(plugin)).rejects.toThrow();
  f.expire();
  await expect(open(skill)).rejects.toThrow();
  expect(f.requests.some(({ method }) => method === "turn/start")).toBe(false);
});
