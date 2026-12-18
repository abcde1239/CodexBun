import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
import { resolve } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { diagnoseCodexCli } from "@host/codex/runtime/cliDiagnostic.ts";
import { projectQuota, readAccountQuota } from "@host/codex/runtime/accountQuota.ts";
import { createAccountLogin } from "@host/codex/runtime/accountLogin.ts";
import { fetchComposerModels } from "@host/codex/runtime/composerModels.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
vi.mock("@host/codex/runtime/cliDiagnostic.ts", () => ({ diagnoseCodexCli: vi.fn() }));
const open = vi.mocked(openAppServer);
const workspacePath = resolve(".");
const other = resolve("other");
const scope = { workspacePath };
function setup() {
  const publish = vi.fn();
  const pick = vi
    .fn<() => Promise<string[]>>()
    .mockResolvedValueOnce([workspacePath])
    .mockResolvedValueOnce([other]);
  const host = createWindowWorkspace(pick, { binary: "fixture-codex", onEvent() {} }, publish);
  return { host, publish };
}
beforeEach(() => {
  open.mockReset();
});

test("discovery coalesces callers, follows opaque cursors and returns only visible turn slugs without creating a thread", async () => {
  const { host, publish } = setup();
  const close = vi.fn(async () => {});
  const model = {
    id: "not-a-turn-slug",
    model: "alpha",
    displayName: "Alpha",
    isDefault: true,
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: [
      { reasoningEffort: "high", description: "private" },
      { reasoningEffort: "future-effort" },
    ],
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      data: [model, { ...model, model: "hidden", hidden: true }],
      nextCursor: "next+/=",
    })
    .mockResolvedValueOnce({
      data: [model, { id: "no-slug" }, { model: "beta" }],
      nextCursor: null,
    });
  request.mockResolvedValue({
    config: {
      model: "alpha",
      model_reasoning_effort: "high",
      model_catalog_json: "C:/sensitive/cc-switch-model-catalog.json",
      privateValue: "must not leave host",
    },
  });
  open.mockResolvedValue({ request, close });
  await expect(host.listComposerModels(scope)).rejects.toThrow();
  await host.selectWorkspace();
  await expect(host.listComposerModels({ workspacePath: other })).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  const results = await Promise.all([
    host.listComposerModels(scope),
    host.listComposerCatalog(scope),
  ]);
  const expected = [
    {
      id: "alpha",
      label: "Alpha",
      efforts: ["high", "future-effort"],
      defaultEffort: "high",
      isDefault: true,
    },
    { id: "beta", label: "beta", efforts: [], defaultEffort: null, isDefault: false },
  ];
  expect(results).toEqual([
    expected,
    { models: expected, configured: { model: "alpha", effort: "high" }, ccsMarker: true },
  ]);
  expect(open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspace: workspacePath, binary: "fixture-codex" }),
  );
  expect(request.mock.calls).toEqual([
    ["model/list", {}],
    ["model/list", { cursor: "next+/=" }],
    ["config/read", { cwd: workspacePath, includeLayers: false }],
  ]);
  expect(close).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
  await host.close();
});

test("cursor loops and provider errors release discovery and do not expose raw diagnostics", async () => {
  const { host } = setup();
  await host.selectWorkspace();
  const close = vi.fn(async () => {});
  const request = vi
    .fn()
    .mockResolvedValueOnce({ data: [], nextCursor: "same" })
    .mockResolvedValueOnce({ data: [], nextCursor: "same" })
    .mockRejectedValueOnce(new Error("sensitive provider diagnostic"))
    .mockResolvedValueOnce({ data: [], nextCursor: null })
    .mockRejectedValueOnce(new Error("Optional configuration unavailable"));
  open.mockResolvedValue({ request, close });
  await expect(host.listComposerModels(scope)).rejects.toThrow("无法读取当前项目的模型列表");
  await expect(host.listComposerModels(scope)).rejects.toThrow(/^无法读取当前项目的模型列表。$/);
  await expect(host.listComposerModels(scope)).resolves.toEqual([]);
  expect(close).toHaveBeenCalledTimes(3);
  await host.close();
});

test("startup distinguishes the CLI, handshake, login and catalog boundaries", async () => {
  const probe = () =>
    fetchComposerModels(workspacePath, undefined, new AbortController().signal, true);
  const diagnostic = vi.mocked(diagnoseCodexCli);
  open.mockRejectedValue(new Error("private engine diagnostics"));
  diagnostic.mockResolvedValueOnce({
    status: "unavailable",
    source: "PATH",
    detail: "missing",
    missingInstallation: true,
  });
  await expect(probe()).resolves.toEqual({ models: [], startupIssue: "cli-missing" });
  diagnostic.mockResolvedValueOnce({ status: "ready", source: "PATH", version: "0.172.0" });
  await expect(probe()).resolves.toEqual({ models: [], startupIssue: "handshake" });

  const close = vi.fn(async () => {});
  vi.stubEnv("OPENAI_BASE_URL", undefined);
  const request = vi
    .fn()
    .mockResolvedValueOnce({ config: { model_provider: "openai" } })
    .mockResolvedValueOnce({ account: null, requiresOpenaiAuth: true });
  open.mockResolvedValue({ close, request });
  await expect(probe()).resolves.toEqual({ models: [], startupIssue: "login" });
  expect(request).toHaveBeenNthCalledWith(2, "account/read", { refreshToken: false });
  vi.unstubAllEnvs();
  request
    .mockResolvedValueOnce({ config: { model_provider: "proxy" } })
    .mockRejectedValueOnce(new Error("provider secret"));
  await expect(probe()).resolves.toEqual({ models: [], startupIssue: "provider" });
  expect(close).toHaveBeenCalledTimes(2);
});

test.each(["switch", "close"])(
  "%s aborts an in-flight catalog request and drains its server",
  async (action) => {
    const { host } = setup();
    await host.selectWorkspace();
    const started = Promise.withResolvers<void>();
    const drain = Promise.withResolvers<void>();
    const close = vi.fn(() => drain.promise);
    open.mockImplementationOnce(async ({ signal }) => ({
      close,
      request() {
        started.resolve();
        return new Promise((_, reject) =>
          signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
        );
      },
    }));
    const stale = expect(host.listComposerModels(scope)).rejects.toThrow();
    await started.promise;
    const done = vi.fn();
    const navigation = (action === "switch" ? host.selectWorkspace() : host.close()).then(done);
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(done).not.toHaveBeenCalled();
    drain.resolve();
    await Promise.all([stale, navigation]);
    await expect(host.listComposerModels(scope)).rejects.toThrow();
    await host.close();
  },
);

test("main and side RPCs send only their own model/effort; omission inherits, explicit defaults are forwarded", async () => {
  const { host } = setup();
  await host.selectWorkspace();
  const calls: [string, object][] = [];
  let count = 0;
  open.mockImplementation(async ({ onNotification }) => {
    const threadId = `thread-${++count}`;
    return {
      close: async () => {},
      async request(method, params) {
        calls.push([method, params]);
        if (method === "thread/start") return readOnlyReceipt(threadId, workspacePath);
        if (method !== "turn/start") throw new Error(method);
        const id = `turn-${calls.length}`;
        onNotification({
          method: "turn/completed",
          params: { threadId, turn: { id, status: "completed" } },
        });
        return { turn: { id } };
      },
    };
  });
  const main = {
    model: "main-slug",
    effort: "high",
    sandboxPolicy: { type: "dangerFullAccess" },
    approvalPolicy: "on-request",
  };
  host.submitMessage({ ...scope, requestId: "m1", text: "one", options: main });
  await vi.waitFor(() => expect(calls.length).toBe(2));
  await host.sendSideChat({ ...scope, text: "two", options: { model: "side-slug" } });
  await host.sendSideChat({ ...scope, text: "three", options: { effort: "low" } });
  await host.sendMessage("four");
  host.submitMessage({
    ...scope,
    requestId: "m2",
    text: "five",
    options: { model: "catalog-default", effort: "medium" },
  });
  await vi.waitFor(() => expect(calls.length).toBe(7));
  const thread = (rawRecovery = false) => [
    "thread/start",
    {
      cwd: workspacePath,
      ...(rawRecovery ? { experimentalRawEvents: true } : {}),
      sandbox: "read-only",
      approvalPolicy: "never",
      approvalsReviewer: "user",
      runtimeWorkspaceRoots: [workspacePath],
    },
  ];
  const turn = (text: string, threadId: string, options = {}) => [
    "turn/start",
    { threadId, input: [{ type: "text", text, text_elements: [] }], ...options },
  ];
  expect(calls).toEqual([
    thread(true),
    turn("one", "thread-1", { model: "main-slug", effort: "high" }),
    thread(),
    turn("two", "thread-2", { model: "side-slug" }),
    turn("three", "thread-2", { effort: "low" }),
    turn("four", "thread-1"),
    turn("five", "thread-1", { model: "catalog-default", effort: "medium" }),
  ]);
  await host.close();
});

test("CC Switch model errors preserve the marker and never prompt for official login", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ config: { model_provider: "cc-switch-official" } })
    .mockRejectedValueOnce(new Error("offline"));
  open.mockResolvedValue({ request, close: vi.fn() });
  await expect(
    fetchComposerModels(workspacePath, undefined, new AbortController().signal, true),
  ).resolves.toEqual({ models: [], startupIssue: "provider", ccsMarker: true });
  expect(request.mock.calls.map((call) => call[0])).toEqual(["config/read", "model/list"]);
});

test.each(["success", "cancel", "managed", "invalid-url"])("browser login: %s", async (mode) => {
  vi.stubEnv("OPENAI_BASE_URL", undefined);
  try {
    const owner = new AbortController();
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        config: { model_provider: mode === "managed" ? "cc-switch-official" : "openai" },
      })
      .mockResolvedValueOnce({ account: null, requiresOpenaiAuth: true })
      .mockResolvedValueOnce({
        loginId: "test",
        authUrl:
          mode === "invalid-url"
            ? "https://example.org/oauth/authorize"
            : "https://auth.openai.com/oauth/authorize",
      })
      .mockResolvedValue({});
    const close = vi.fn(async () => {});
    open.mockResolvedValue({ request, close });
    const browser = vi.fn(() => true);
    const login = createAccountLogin(undefined, owner.signal, browser);
    const result = login.start("one", workspacePath, () => true);
    if (mode === "managed" || mode === "invalid-url") {
      expect(await result).toBe(mode === "managed" ? "changed" : "failed");
      expect(browser).not.toHaveBeenCalled();
      if (mode === "managed") expect(request).toHaveBeenCalledTimes(1);
    } else {
      await vi.waitFor(() => expect(browser).toHaveBeenCalledOnce());
      expect(await login.start("two", workspacePath, () => true)).toBe("busy");
      const notify = open.mock.calls[0][0].onNotification;
      notify({
        method: "account/login/completed",
        params: { loginId: "unrelated", success: false },
      });
      if (mode === "cancel") login.cancel("one");
      else
        notify({ method: "account/login/completed", params: { loginId: "test", success: true } });
      expect(await result).toBe(mode === "cancel" ? "failed" : "success");
      if (mode === "cancel")
        expect(request).toHaveBeenLastCalledWith(
          "account/login/cancel",
          { loginId: "test" },
          expect.any(AbortSignal),
        );
    }
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("login handles completion in the same response batch without reopening the browser", async () => {
  vi.stubEnv("OPENAI_BASE_URL", undefined);
  const owner = new AbortController();
  try {
    const browser = vi.fn(() => false);
    open.mockImplementationOnce(async ({ onNotification }) => ({
      close: async () => {},
      async request(method) {
        if (method === "config/read") return { config: { model_provider: "openai" } };
        if (method === "account/read") return { account: null, requiresOpenaiAuth: true };
        if (method !== "account/login/start") throw new Error(method);
        onNotification({
          method: "account/login/completed",
          params: { loginId: "test", success: true },
        });
        onNotification({
          method: "account/login/completed",
          params: { loginId: "other", success: false },
        });
        return { loginId: "test", authUrl: "https://auth.openai.com/oauth/authorize" };
      },
    }));
    const login = createAccountLogin(undefined, owner.signal, browser);
    await expect(login.start("early", workspacePath, () => true)).resolves.toBe("success");
    expect(browser).not.toHaveBeenCalled();
  } finally {
    owner.abort();
    vi.unstubAllEnvs();
  }
});

test("cancelling a pending login handshake frees the slot for another window", async () => {
  const owner = new AbortController();
  const stalled = Promise.withResolvers<Awaited<ReturnType<typeof openAppServer>>>();
  open.mockImplementationOnce(({ signal }) => {
    signal!.addEventListener("abort", () => stalled.reject(new Error("cancelled")), { once: true });
    return stalled.promise;
  });
  const login = createAccountLogin(undefined, owner.signal, vi.fn());
  const attempt = login.start("first", workspacePath, () => true);
  try {
    login.cancel("first");
    expect(open.mock.calls[0][0].signal?.aborted).toBe(true);
    await expect(attempt).resolves.toBe("failed");
    const next = createAccountLogin(undefined, owner.signal, vi.fn());
    open.mockRejectedValueOnce(new Error("offline"));
    await expect(next.start("second", workspacePath, () => true)).resolves.toBe("failed");
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    stalled.reject(new Error("cleanup"));
    owner.abort();
    await attempt;
  }
});

test("quota reports only remaining windows, reset times and balances", () => {
  expect(
    projectQuota(
      {
        primary: { usedPercent: 23, windowDurationMins: 300, resetsAt: 1800000000 },
        secondary: { usedPercent: 102 },
        credits: { balance: "0" },
        planType: "plus",
        privateField: "hidden",
      },
      false,
    ),
  ).toEqual({
    status: "ready",
    windows: [{ remaining: 77, minutes: 300, resetsAt: 1800000000000 }, { remaining: 0 }],
    credits: "0",
    plan: "plus",
    blocked: true,
  });
  expect(
    projectQuota(
      {
        primary: { usedPercent: -2 },
        secondary: { usedPercent: null },
        credits: { balance: "invalid" },
      },
      null,
    ),
  ).toEqual({ status: "unavailable" });
});
test.each(["cc-switch-official", "proxy", "apiKey", "chatgpt", "changed"])(
  "quota lookup respects %s source",
  async (mode) => {
    vi.stubEnv("OPENAI_BASE_URL", undefined);
    try {
      let current = true;
      const close = vi.fn(async () => {});
      const request = vi
        .fn()
        .mockResolvedValueOnce({
          config: {
            model_provider: ["proxy", "cc-switch-official"].includes(mode) ? mode : "openai",
          },
        })
        .mockResolvedValueOnce({ account: { type: mode === "apiKey" ? "apiKey" : "chatgpt" } })
        .mockImplementationOnce(async () => {
          if (mode === "changed") current = false;
          return { rateLimits: { primary: { usedPercent: 50 } } };
        });
      open.mockResolvedValue({ request, close });
      const result = await readAccountQuota(
        workspacePath,
        undefined,
        new AbortController().signal,
        () => current,
      );
      expect(result.status).toBe(mode === "chatgpt" ? "ready" : "unsupported");
      expect(request.mock.calls.some((call) => call[0] === "account/rateLimits/read")).toBe(
        ["chatgpt", "changed"].includes(mode),
      );
      expect(close).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
