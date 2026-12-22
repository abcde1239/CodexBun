import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  attachChromeWindow,
  createDailyChromeConnections,
  dailyChromeList,
  dailyChromeReadbackSnapshot,
  openCuaBrowser,
  readChromeWindow,
  readSelectedChromeTab,
  type CuaBrowserClient,
} from "@host/platform/windows/cua/cuaBrowserClient.ts";
import { createCuaBrowserConnection } from "@host/platform/windows/cua/cuaBrowserConnection.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));

type Args = Record<string, unknown>;
const window = { pid: 17, windowId: 19 };
const driver = resolve("fixture/cua-driver.exe");
const origin = "https://example.test:8443";
const names = (tools: { name: string }[]) => tools.map(({ name }) => name);
const signal = () => new AbortController().signal;
const bound = (url = `${origin}/path?q=secret#secret`, targetId = "bt-test") => ({
  status: "ok",
  mode: "bind",
  binding_quality: "exact",
  binding_route: "native_cdp_window",
  endpoint_access_class: "existing_profile_approved",
  target_id: targetId,
  tabs: [
    { tab_id: "tab-test", url, title: `Account ${origin}/private?token=secret` },
    { tab_id: "tab-settings", url: "chrome://settings/", title: "Settings" },
    { tab_id: "tab-credentials", url: "https://name:secret@example.test/", title: "Credentials" },
  ],
});
const snapshot = (url = `${origin}/document?q=secret`, fields: Args = {}) => ({
  status: "ok",
  mode: "snapshot",
  target_id: "bt-test",
  tab_id: "tab-test",
  snapshot: { format: "semantic_v2" },
  page: { url, title: `Account ${origin}/private?token=secret` },
  outline: "MUST NOT LEAVE THE DRIVER ADAPTER",
  refs: [{ name: "Private button" }],
  ...fields,
});
const windowsResult = {
  windows: [{ pid: window.pid, window_id: window.windowId, title: "Chrome Fixture" }],
};
const refused = {
  status: "refused",
  refusal: { code: "browser_consent_required" },
  next_call: { arguments: { pid: 90, allow_launch: true } },
};
const prepared = {
  status: "ok",
  prepared: true,
  action: "attached_existing_profile",
  prepared_pid: window.pid,
  attachment: { kind: "existing_profile" },
  endpoint_ownership: { owner_pid: window.pid, listener_pid: window.pid },
};

function fakeProcess(
  tool: (name: string, args: Args) => Args | Args[] | Promise<Args | Args[]>,
  toolError: (name: string, args: Args) => boolean = () => false,
  toolEnvelope: (name: string, args: Args) => Args = () => ({}),
) {
  const calls: { name: string; args: Args }[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  child.stdin.on("finish", () => child.emit("exit"));
  child.stdin.on("data", (bytes: Buffer) => {
    const request = JSON.parse(bytes.toString());
    if (!request.id) return;
    const reply = (result: Args) => {
      const response = JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n";
      child.stdout.write(response.slice(0, 7));
      child.stdout.write(response.slice(7));
    };
    if (request.method === "initialize") {
      reply({ protocolVersion: "2025-06-18", serverInfo: { name: "cua-driver" } });
      return;
    }
    const { name, arguments: args } = request.params;
    calls.push({ name, args });
    void Promise.resolve(tool(name, args)).then((structuredContent) =>
      reply({
        structuredContent,
        ...(toolError(name, args) && { isError: true }),
        ...toolEnvelope(name, args),
      }),
    );
  });
  return { child, calls };
}

function scripted(replies: Args[]): CuaBrowserClient {
  return { call: vi.fn(async () => replies.shift() ?? {}), close: vi.fn() };
}

function standard(name: string): Args {
  if (name === "list_windows") return windowsResult;
  if (name === "get_browser_state") return bound();
  return { status: "ok" };
}

function fixture() {
  return createCuaBrowserConnection(
    () => true,
    async () => driver,
    () => true,
  );
}

async function selectWindows(flow: ReturnType<typeof fixture>) {
  const listed = await flow.manage({ action: "discover" });
  expect(listed).toMatchObject({
    state: "windows",
    choices: [{ label: "窗口 1 · Chrome Fixture" }],
  });
  return listed.choices![0].id;
}

afterEach(() => {
  spawn.mockReset();
  vi.useRealTimers();
});

test("driver modes permit only the authorized calls and release a private MCP session", async () => {
  const proc = fakeProcess(standard);
  spawn.mockReturnValueOnce(proc.child);
  const client = await openCuaBrowser(driver, "discovery", signal());
  expect(spawn.mock.calls[0][1]).toEqual(["mcp", "--direct", "--text-only"]);
  await expect(client.call("browser_prepare", {}, signal())).rejects.toThrow();
  const onDispatch = vi.fn(() => expect(names(proc.calls)).toEqual(["list_windows"]));
  await expect(
    client.call("list_windows", { app: "Edge" }, signal(), onDispatch),
  ).rejects.toThrow();
  expect(onDispatch).not.toHaveBeenCalled();
  await client.call("list_windows", { app: "Chrome" }, signal(), onDispatch);
  expect(onDispatch).toHaveBeenCalledOnce();
  client.close();
  await expect(client.call("list_windows", { app: "Chrome" }, signal())).rejects.toThrow();
  expect(names(proc.calls)).toEqual(["list_windows", "end_session"]);
  expect(proc.calls[1].args).toEqual({ session: proc.calls[0].args.session });
  expect(proc.calls[0].args.session).toMatch(/^codexbun-browser-/);
});

test("only a successful array reply supplies Chrome windows", async () => {
  for (const isError of [false, true]) {
    const proc = fakeProcess(
      () => windowsResult.windows,
      () => isError,
    );
    spawn.mockReturnValueOnce(proc.child);
    const client = await openCuaBrowser(driver, "discovery", signal());
    try {
      const read = client.call("list_windows", dailyChromeList, signal());
      if (isError) await expect(read).rejects.toThrow();
      else await expect(read).resolves.toEqual(windowsResult);
    } finally {
      client.close();
    }
  }
});

test.each([
  { status: "failed" },
  { status: "error" },
  { status: "refused" },
  { ok: false },
  { success: false },
])("failed browser reads cannot supply window or page evidence (%j)", async (failure) => {
  for (const [name, response] of [
    ["list_windows", windowsResult],
    [
      "get_window_state",
      { pid: window.pid, window_id: window.windowId, elements: [{ role: "Document" }] },
    ],
  ] as const) {
    const proc = fakeProcess(() => ({ ...response, ...failure }));
    spawn.mockReturnValueOnce(proc.child);
    const connections = createDailyChromeConnections();
    try {
      const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
      const args =
        name === "list_windows"
          ? dailyChromeList
          : { pid: window.pid, window_id: window.windowId, ...dailyChromeReadbackSnapshot };
      await expect(client.call(name, args)).rejects.toThrow();
      expect(names(proc.calls)).toEqual([name, "end_session"]);
    } finally {
      connections.close();
    }
  }
  const shared = fakeProcess((name) =>
    name === "get_browser_state" ? snapshot(undefined, failure) : standard(name),
  );
  spawn.mockReturnValueOnce(shared.child);
  const client = await openCuaBrowser(driver, "existing", signal());
  try {
    await expect(
      readSelectedChromeTab(
        client,
        window,
        { targetId: "bt-test", tabId: "tab-test", origin },
        signal(),
      ),
    ).rejects.toThrow();
    expect(names(shared.calls)).toEqual(["list_windows", "get_browser_state", "end_session"]);
  } finally {
    client.close();
  }
});

test("daily Chrome keeps separate lazy sessions and checks each borrowed authorization", async () => {
  const launch = fakeProcess(standard);
  const navigation = fakeProcess(standard);
  spawn.mockReturnValueOnce(launch.child).mockReturnValueOnce(navigation.child);
  const connections = createDailyChromeConnections();
  const first = new AbortController();
  const firstGuard = vi.fn(() => first.signal.throwIfAborted());
  const denied = new Error("revoked");
  let allowed = true;
  const nextGuard = () => {
    if (!allowed) throw denied;
  };
  expect(spawn).not.toHaveBeenCalled();
  try {
    const firstClient = await connections.borrow(driver, "daily-launch", first.signal, firstGuard);
    await firstClient.call("list_windows", dailyChromeList);
    firstClient.release();
    first.abort();

    const next = new AbortController();
    const nextClient = await connections.borrow(driver, "daily-launch", next.signal, nextGuard);
    allowed = false;
    await expect(nextClient.call("list_windows", dailyChromeList)).rejects.toBe(denied);
    allowed = true;
    await expect(firstClient.call("list_windows", dailyChromeList)).rejects.toThrow();
    await nextClient.call("list_windows", dailyChromeList);
    next.abort();
    await expect(nextClient.call("list_windows", dailyChromeList)).rejects.toThrow();
    nextClient.release();
    expect(spawn).toHaveBeenCalledOnce();
    expect(names(launch.calls)).toEqual(["list_windows", "list_windows"]);
    expect(launch.calls[1].args.session).toBe(launch.calls[0].args.session);

    const nav = await connections.borrow(driver, "daily-navigation", signal(), nextGuard);
    await expect(nav.call("launch_app", {})).rejects.toThrow();
    await nav.call("list_windows", dailyChromeList);
    nav.release();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(names(navigation.calls)).toEqual(["list_windows"]);
    expect(navigation.calls[0].args.session).not.toBe(launch.calls[0].args.session);
  } finally {
    connections.close();
    connections.close();
  }
  expect(names(launch.calls)).toEqual(["list_windows", "list_windows", "end_session"]);
  expect(names(navigation.calls)).toEqual(["list_windows", "end_session"]);
  expect(launch.calls[2].args).toEqual({ session: launch.calls[0].args.session });
  expect(navigation.calls[1].args).toEqual({ session: navigation.calls[0].args.session });
});

test("daily readback accepts only the fixed projected plan for the exact native window", async () => {
  const proc = fakeProcess(standard);
  spawn.mockReturnValueOnce(proc.child);
  const connections = createDailyChromeConnections();
  try {
    const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
    const args = { pid: window.pid, window_id: window.windowId, ...dailyChromeReadbackSnapshot };
    await expect(client.call("get_window_state", args)).resolves.toMatchObject({ status: "ok" });
    await expect(client.call("get_window_state", { ...args, query: "Play" })).rejects.toThrow();
    await expect(client.call("get_window_state", { ...args, max_depth: 8 })).rejects.toThrow();
    await expect(
      client.call("get_window_state", { ...args, include_screenshot: true }),
    ).rejects.toThrow();
    expect(names(proc.calls)).toEqual(["get_window_state"]);
    client.release();
  } finally {
    connections.close();
  }
});

test.each([
  [{}, {}, true],
  [{ dispatched: true }, {}, false],
  [{ committed: "partial" }, {}, false],
  [{ event_kind: "click" }, {}, false],
  [{ target_class: "Other" }, {}, false],
  [{ escalation: undefined }, {}, false],
  [{}, { verified: true }, false],
])(
  "daily Chrome recognizes only the structured Cua 0.84 no-route refusal %j %j",
  async (inner, outer, accepted) => {
    const process = fakeProcess(
      () => ({
        code: "background_unavailable",
        effect: "refused",
        event_kind: "keystroke",
        target_class: "Chrome_WidgetWin_1",
        escalation: { recommended: "foreground" },
        ...inner,
      }),
      () => true,
      () => outer,
    );
    spawn.mockReturnValueOnce(process.child);
    const connections = createDailyChromeConnections();
    try {
      const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
      const reply = client.call("press_key", {
        pid: window.pid,
        window_id: window.windowId,
        key: "return",
        element_token: "s12345678:7",
        delivery_mode: "background",
      });
      if (accepted)
        await expect(reply).resolves.toMatchObject({
          code: "background_unavailable",
          dispatched: false,
        });
      else await expect(reply).rejects.toThrow("无法核实 Chrome 操作是否已派发");
    } finally {
      connections.close();
    }
  },
);

test("daily navigation preserves the real driver refusal envelope and allows only exact foreground Enter", async () => {
  const refused = { code: "background_unavailable", effect: "refused", committed: "not_committed" };
  const returnsRefusal = (name: string, args: Args) =>
    name === "press_key" && args.delivery_mode === "background";
  const process = fakeProcess(
    (name, args) => (returnsRefusal(name, args) ? refused : standard(name)),
    returnsRefusal,
  );
  spawn.mockReturnValueOnce(process.child);
  const connections = createDailyChromeConnections();
  try {
    const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
    const exact = {
      pid: window.pid,
      window_id: window.windowId,
      key: "return",
      element_token: "s12345678:7",
      ui_tree_revision: 2,
    };
    await expect(
      client.call("press_key", { ...exact, delivery_mode: "background" }),
    ).resolves.toEqual(refused);
    await expect(client.call("click", { ...exact, delivery_mode: "foreground" })).rejects.toThrow();
    await expect(
      client.call("press_key", { ...exact, element_token: undefined, delivery_mode: "foreground" }),
    ).rejects.toThrow();
    await expect(
      client.call("press_key", { ...exact, key: "escape", delivery_mode: "foreground" }),
    ).rejects.toThrow();
    await expect(
      client.call("press_key", { ...exact, delivery_mode: "foreground" }),
    ).resolves.toMatchObject({ status: "ok" });
    client.release();
    expect(spawn).toHaveBeenCalledWith(
      driver,
      ["mcp", "--direct", "--text-only"],
      expect.any(Object),
    );
    expect(names(process.calls)).toEqual(["press_key", "press_key"]);
    expect(process.calls[0].args.session).toBe(process.calls[1].args.session);
  } finally {
    connections.close();
  }
});

test("daily Chrome replaces a lost transport for the next borrow without replaying dispatched input", async () => {
  const broken = fakeProcess((name) => {
    if (name === "press_key") {
      broken.child.emit("exit");
      return new Promise(() => {});
    }
    return standard(name);
  });
  const next = fakeProcess(standard);
  spawn.mockReturnValueOnce(broken.child).mockReturnValueOnce(next.child);
  const connections = createDailyChromeConnections();
  const guard = () => {};
  const dispatched = vi.fn();
  try {
    const first = await connections.borrow(driver, "daily-navigation", signal(), guard);
    await expect(
      first.call(
        "press_key",
        {
          pid: window.pid,
          window_id: window.windowId,
          key: "return",
          delivery_mode: "background",
          element_token: "s12345678:7",
        },
        dispatched,
      ),
    ).rejects.toThrow();
    first.release();
    expect(dispatched).toHaveBeenCalledOnce();
    expect(names(broken.calls)).toEqual(["press_key"]);
    expect(spawn).toHaveBeenCalledOnce();

    const second = await connections.borrow(driver, "daily-navigation", signal(), guard);
    await second.call("list_windows", dailyChromeList);
    second.release();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(names(next.calls)).toEqual(["list_windows"]);
    expect(next.calls[0].args.session).not.toBe(broken.calls[0].args.session);
  } finally {
    connections.close();
  }
});

test("a borrowed Chrome readback observes its own cancellation after dispatch", async () => {
  const process = fakeProcess((name) =>
    name === "list_windows" ? new Promise(() => {}) : standard(name),
  );
  spawn.mockReturnValueOnce(process.child);
  const connections = createDailyChromeConnections();
  const cancel = new AbortController();
  try {
    const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
    try {
      const readback = client.call("list_windows", dailyChromeList, undefined, cancel.signal);
      const failure = expect(readback).rejects.toThrow("Chrome 驱动连接已关闭或不可用。");
      expect(names(process.calls)).toEqual(["list_windows"]);
      cancel.abort(new Error("readback cancelled"));
      await failure;
      expect(names(process.calls)).toEqual(["list_windows", "end_session"]);
    } finally {
      client.release();
    }
  } finally {
    connections.close();
  }
});

test("explicit preparation binds the fresh window and limits the result to website metadata", async () => {
  let read = 0;
  const proc = fakeProcess(
    (name) => {
      if (name === "list_windows") return windowsResult;
      if (name === "browser_prepare") return prepared;
      if (name === "get_browser_state")
        return ++read === 1 ? { ...refused, success: false } : bound();
      return { status: "ok" };
    },
    (name) => name === "get_browser_state" && read === 1,
  );
  spawn.mockReturnValueOnce(proc.child);
  const client = await openCuaBrowser(driver, "existing", signal());
  expect(spawn.mock.calls[0][1]).toContain("existing-profile");
  try {
    await expect(
      client.call("get_browser_state", { tab_id: "tab-test" }, signal()),
    ).rejects.toThrow();
    await expect(attachChromeWindow(client, window, signal())).resolves.toEqual({
      targetId: "bt-test",
      tabs: [{ tabId: "tab-test", origin, label: "Account" }],
    });
    expect(names(proc.calls)).toEqual([
      "list_windows",
      "get_browser_state",
      "browser_prepare",
      "list_windows",
      "get_browser_state",
    ]);
    expect(proc.calls[2].args).toMatchObject({
      pid: window.pid,
      window_id: window.windowId,
      allow_launch: false,
      strategy: { kind: "existing_profile" },
      delivery_mode: "background",
    });
  } finally {
    client.close();
  }
});

test("an absent anchor, mismatched owner, or non-metadata reply fails closed", async () => {
  const gone = scripted([{ windows: [] }]);
  await expect(attachChromeWindow(gone, window, signal())).rejects.toThrow();
  expect(gone.call).toHaveBeenCalledTimes(1);
  expect(gone.close).toHaveBeenCalledOnce();

  const mismatch = scripted([
    windowsResult,
    refused,
    { ...prepared, endpoint_ownership: { owner_pid: 91, listener_pid: 91 } },
  ]);
  await expect(attachChromeWindow(mismatch, window, signal())).rejects.toThrow();
  expect(mismatch.call).toHaveBeenCalledTimes(3);
  expect(mismatch.close).toHaveBeenCalledOnce();

  const content = scripted([windowsResult, { ...bound(), content_refs: [] }]);
  await expect(readChromeWindow(content, window, signal())).rejects.toThrow();
});

test("selection pins both opaque IDs, idle status never polls, and a cross-origin read revokes the shared tab", async () => {
  let url = `${origin}/path`;
  const discover = fakeProcess(standard);
  const existing = fakeProcess((name, args) =>
    name === "get_browser_state" && args.tab_id ? snapshot(url) : standard(name),
  );
  spawn.mockReturnValueOnce(discover.child).mockReturnValueOnce(existing.child);
  const flow = fixture();
  expect(await flow.manage({ action: "status" })).toEqual({ state: "idle" });
  expect(spawn).not.toHaveBeenCalled();
  const windowId = await selectWindows(flow);
  expect(names(discover.calls)).toEqual(["list_windows", "end_session"]);
  const staged = await flow.manage({ action: "attach", id: windowId });
  expect(staged).toMatchObject({ state: "tabs", choices: [{ label: `${origin} · Account` }] });
  expect(staged.choices![0].id).not.toBe("tab-test");
  expect(flow.current(signal())).toBeUndefined();
  expect(
    await flow.manage({ action: "share", id: staged.choices![0].id, localReadConsent: true }),
  ).toEqual({
    state: "connected",
    origin,
  });
  const pinnedCalls = () =>
    existing.calls.filter(({ name, args }) => name === "get_browser_state" && args.tab_id);
  expect(pinnedCalls()).toHaveLength(1);
  const task = flow.current(signal())!;
  const target = (await task.list())[0];
  await task.open(target.id);
  expect(pinnedCalls()).toHaveLength(1);
  expect(await task.read(origin)).toEqual({ text: `来源：${origin}\n标题：Account`, controls: [] });
  expect(pinnedCalls()).toHaveLength(2);
  expect(await flow.manage({ action: "refresh" })).toEqual({ state: "connected", origin });
  const pinned = pinnedCalls();
  expect(pinned).toHaveLength(3);
  for (const { args } of pinned) {
    expect(args).toEqual({
      target_id: "bt-test",
      tab_id: "tab-test",
      include_screenshot: false,
      snapshot_format: "semantic_v2",
      query: expect.stringMatching(/^codexbun-tab-check-[\da-f-]{36}$/iu),
      session: expect.any(String),
    });
  }
  expect(new Set(pinned.map(({ args }) => args.query)).size).toBe(3);
  url = "https://example.test/private/other";
  const present = existing.calls.length;
  expect(await flow.manage({ action: "status" })).toMatchObject({ state: "connected" });
  expect(existing.calls).toHaveLength(present);
  await expect(task.read(origin)).rejects.toThrow();
  expect(await flow.manage({ action: "status" })).toEqual({ state: "idle" });
  expect(names(existing.calls)).toContain("end_session");
  expect(flow.current(signal())).toBeUndefined();
  await expect(task.read(origin)).rejects.toThrow();
});

test("rejects selection without express local-read consent before querying the selected tab", async () => {
  const discover = fakeProcess(standard);
  const existing = fakeProcess((name, args) =>
    name === "get_browser_state" && args.tab_id ? snapshot(`${origin}/path`) : standard(name),
  );
  spawn.mockReturnValueOnce(discover.child).mockReturnValueOnce(existing.child);
  const flow = fixture();
  const windowId = await selectWindows(flow);
  const staged = await flow.manage({ action: "attach", id: windowId });
  await expect(
    flow.manage({ action: "share", id: staged.choices![0].id } as never),
  ).rejects.toThrow();
  expect(existing.calls).not.toContainEqual(
    expect.objectContaining({ args: expect.objectContaining({ tab_id: "tab-test" }) }),
  );
  expect(await flow.manage({ action: "status" })).toEqual({ state: "idle" });
});

test("refreshes an empty candidate list without preparing again and numbers equal labels", async () => {
  let refreshed = false;
  const discover = fakeProcess(standard);
  const existing = fakeProcess((name) => {
    if (name !== "get_browser_state") return standard(name);
    if (!refreshed) return { ...bound(), tabs: [] };
    const one = bound().tabs[0];
    return { ...bound(), tabs: [one, { ...one, tab_id: "tab-other" }] };
  });
  spawn.mockReturnValueOnce(discover.child).mockReturnValueOnce(existing.child);
  const flow = fixture();
  const staged = await flow.manage({ action: "attach", id: await selectWindows(flow) });
  expect(staged.choices).toEqual([]);
  refreshed = true;
  expect((await flow.manage({ action: "status" })).choices).toEqual([]);
  const choices = (await flow.manage({ action: "refresh" })).choices;
  expect(choices?.map(({ label }) => label)).toEqual([
    `${origin} · Account · 1`,
    `${origin} · Account · 2`,
  ]);
  expect(names(existing.calls)).toEqual([
    "list_windows",
    "get_browser_state",
    "list_windows",
    "get_browser_state",
  ]);
  flow.disconnect();
});

test.each([
  snapshot("https://example.test/other"),
  snapshot(`${origin}/one`, { target_id: "bt-changed" }),
  snapshot(`${origin}/one`, { tab_id: "tab-changed" }),
  snapshot(`${origin}/one`, { screenshot: null }),
  snapshot(`${origin}/one`, { snapshot: { format: "other" } }),
  snapshot(`https://name:secret@example.test:8443/one`),
])("rejects unproven or oversized-scope metadata", async (reply) => {
  const client = scripted([windowsResult, reply]);
  await expect(
    readSelectedChromeTab(
      client,
      window,
      { targetId: "bt-test", tabId: "tab-test", origin },
      signal(),
    ),
  ).rejects.toThrow("无法确认");
});

test("reports unsupported before disabled status on other OSes without driver calls", async () => {
  const enabled = vi.fn(() => false);
  const prepare = vi.fn(async () => driver);
  const flow = createCuaBrowserConnection(enabled, prepare, () => false);
  expect(await flow.manage({ action: "status" })).toEqual({ state: "unsupported" });
  expect(enabled).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});

test("disconnect preempts in-flight preparation and discards a late successful reply", async () => {
  const reply = Promise.withResolvers<Args>();
  const began = Promise.withResolvers<void>();
  const discover = fakeProcess(standard);
  const existing = fakeProcess((name) => {
    if (name === "browser_prepare") {
      began.resolve();
      return reply.promise;
    }
    return name === "get_browser_state" ? refused : standard(name);
  });
  spawn.mockReturnValueOnce(discover.child).mockReturnValueOnce(existing.child);
  const flow = fixture();
  const id = await selectWindows(flow);
  const attach = flow.manage({ action: "attach", id });
  await began.promise;
  const failure = expect(attach).rejects.toThrow();
  expect(await flow.manage({ action: "disconnect" })).toEqual({ state: "idle" });
  reply.resolve(prepared);
  await failure;
  expect(await flow.manage({ action: "status" })).toEqual({ state: "idle" });
  expect(names(existing.calls)).toEqual([
    "list_windows",
    "get_browser_state",
    "browser_prepare",
    "end_session",
  ]);
});

test.each([
  { moment: "window lookup", authority: "cancelled" },
  { moment: "window lookup", authority: "revoked" },
  { moment: "queue wait", authority: "revoked" },
])(
  "$authority during $moment cannot dispatch a selected-tab read",
  async ({ moment, authority }) => {
    const lookup = Promise.withResolvers<Args>();
    const looking = Promise.withResolvers<void>();
    let holdLookup = false;
    const discover = fakeProcess(standard);
    const existing = fakeProcess((name, args) => {
      if (name === "list_windows" && holdLookup) {
        holdLookup = false;
        looking.resolve();
        return lookup.promise;
      }
      return name === "get_browser_state" && args.tab_id ? snapshot() : standard(name);
    });
    spawn.mockReturnValueOnce(discover.child).mockReturnValueOnce(existing.child);
    const flow = fixture();
    const controller = new AbortController();
    const reason = new Error(authority);
    let allowed = true;
    function guard() {
      if (!allowed) throw reason;
    }
    try {
      const staged = await flow.manage({ action: "attach", id: await selectWindows(flow) });
      await flow.manage({ action: "share", id: staged.choices![0].id, localReadConsent: true });
      const surface = flow.current(controller.signal)!;
      await surface.open((await surface.list())[0].id, guard);
      const pinnedCalls = () =>
        existing.calls.filter(({ name, args }) => name === "get_browser_state" && args.tab_id);
      const take = existing.calls.length;
      holdLookup = true;
      const refreshing = moment === "queue wait" ? flow.manage({ action: "refresh" }) : undefined;
      const pending = expect(surface.read(origin, guard)).rejects.toThrow(authority);
      await looking.promise;
      expect(pinnedCalls()).toHaveLength(1);
      if (authority === "cancelled") controller.abort(reason);
      else allowed = false;
      lookup.resolve(windowsResult);
      await pending;
      await refreshing;
      expect(names(existing.calls.slice(take))).toEqual([
        "list_windows",
        ...(refreshing ? ["get_browser_state"] : []),
      ]);
      expect(await flow.manage({ action: "status" })).toEqual({ state: "connected", origin });
      const another = flow.current(signal())!;
      await another.open((await another.list())[0].id);
      await expect(another.read(origin)).resolves.toMatchObject({
        text: expect.stringContaining("Account"),
      });
    } finally {
      flow.disconnect();
    }
  },
);

test.each([
  [{ ok: false }, {}],
  [{ status: "failed" }, {}],
  [{}, { isError: true }],
  [{}, { committed: "not_committed" }],
])(
  "daily Chrome actions reject outer and inner failures even if verified",
  async (outer, inner) => {
    const process = fakeProcess(
      (name) =>
        name === "press_key" ? { status: "ok", verified: true, ...inner } : standard(name),
      undefined,
      (name) => (name === "press_key" ? outer : {}),
    );
    spawn.mockReturnValueOnce(process.child);
    const connections = createDailyChromeConnections();
    try {
      const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
      await expect(
        client.call("press_key", {
          pid: window.pid,
          window_id: window.windowId,
          key: "return",
          element_token: "s12345678:7",
          delivery_mode: "background",
        }),
      ).rejects.toThrow();
      expect(names(process.calls).filter((name) => name === "press_key")).toHaveLength(1);
    } finally {
      connections.close();
    }
  },
);

test.each([
  [{}, { verified: true }],
  [{ verified: true }, {}],
  [{ dispatched: true }, {}],
  [{}, { committed: "partial" }],
  [{ delivered_chars: 1 }, {}],
  [{ route: "global_input" }, {}],
  [{ delivery_mode: "foreground" }, {}],
  [{ status: "success" }, {}],
  [{}, { path: "foreground" }],
  [{}, { dispatched: undefined }],
  [{}, { ok: true }],
])(
  "daily Chrome does not return a fallback-authorizing refusal with conflicting delivery evidence",
  async (outer, inner) => {
    const refusal = {
      effect: "refused",
      code: "background_unavailable",
      dispatched: false,
      ...inner,
    };
    const process = fakeProcess(
      (name) => (name === "press_key" ? refusal : standard(name)),
      (name) => name === "press_key",
      (name) => (name === "press_key" ? outer : {}),
    );
    spawn.mockReturnValueOnce(process.child);
    const connections = createDailyChromeConnections();
    try {
      const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
      await expect(
        client.call("press_key", {
          pid: window.pid,
          window_id: window.windowId,
          key: "return",
          element_token: "s12345678:7",
          delivery_mode: "background",
        }),
      ).rejects.toThrow("无法核实 Chrome 操作是否已派发");
      expect(names(process.calls).filter((name) => name === "press_key")).toHaveLength(1);
      expect(refusal).toEqual({
        effect: "refused",
        code: "background_unavailable",
        dispatched: false,
        ...inner,
      });
    } finally {
      connections.close();
    }
  },
);

test("text-only refusal cannot prove that daily Chrome did not dispatch Enter", async () => {
  const unstructured = {
    structuredContent: undefined,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          effect: "refused",
          code: "background_unavailable",
          dispatched: false,
        }),
      },
    ],
  };
  const process = fakeProcess(
    standard,
    () => true,
    () => unstructured,
  );
  spawn.mockReturnValueOnce(process.child);
  const connections = createDailyChromeConnections();
  try {
    const client = await connections.borrow(driver, "daily-navigation", signal(), () => {});
    await expect(
      client.call("press_key", {
        pid: window.pid,
        window_id: window.windowId,
        key: "return",
        element_token: "s12345678:7",
        delivery_mode: "background",
      }),
    ).rejects.toThrow("无法核实 Chrome 操作是否已派发");
    expect(names(process.calls).filter((name) => name === "press_key")).toHaveLength(1);
  } finally {
    connections.close();
  }
});

test.each([true, false])(
  "Chrome preparation distinguishes invalid replies from explicit refusal: %s",
  async (invalid) => {
    const proc = fakeProcess((name) => {
      if (name === "browser_prepare") return invalid ? [] : { status: "refused" };
      return name === "get_browser_state" ? refused : standard(name);
    });
    spawn.mockReturnValueOnce(proc.child);
    const client = await openCuaBrowser(driver, "existing", signal());
    try {
      await expect(attachChromeWindow(client, window, signal())).rejects.toThrow(
        invalid ? "无法验证的响应" : "未获得 Chrome 的连接许可",
      );
      expect(names(proc.calls).filter((name) => name === "browser_prepare")).toHaveLength(1);
    } finally {
      client.close();
    }
  },
);
