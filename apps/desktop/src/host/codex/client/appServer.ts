import { desktopPluginId, unsupportedGuiResource } from "../../../shared/computer/computerUse.ts";
import desktop from "../../../../package.json" with { type: "json" };
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { engineEnvironment } from "../runtime/engineEnvironment.ts";
import { promisify } from "node:util";

import { connectProvider } from "../providers/providerLaunch.ts";
import { desktopProviderStore, hasCcsMarker } from "../providers/providerStore.ts";
import { resolveCodexCommand } from "../runtime/launchCommand.ts";
import { engineOverrideArgs } from "../runtime/engineOverrides.ts";
import { engineChoices, type EngineOverrides } from "../../../shared/settings/effectivePolicy.ts";
import { unavailableDesktopTool, type DesktopToolResult } from "../turns/desktopToolProtocol.ts";
import {
  hasBundledOfficeRuntime,
  invalidateOfficePreparation,
  prepareOfficeLaunch,
} from "../resources/bundledOffice.ts";

const exec = promisify(execFile);

export class UnsupportedDiagnosticEngineVersion extends Error {}

type ToolsConfig = {
  update_plan?: { enabled?: boolean };
  experimental_request_user_input?: { enabled?: boolean };
};

/** Supported subset of the installed CLI's v2 ThreadForkParams for attached conversations. */
export type AttachedThreadForkParams = {
  threadId: string;
  attachToSource: true;
  ephemeral: false;
  excludeTurns: true;
  cwd: string;
  runtimeWorkspaceRoots: readonly string[];
  sandbox: string;
  approvalPolicy: string;
  approvalsReviewer: string;
  config?: Record<string, unknown>;
  model?: string;
  modelProvider?: string;
  developerInstructions?: string;
};

export type Packet = {
  id?: number | string;
  method?: string;
  params?: {
    loginId?: unknown;
    success?: unknown;
    threadId?: string;
    turnId?: string;
    itemId?: string;
    delta?: string;
    questions?: unknown;
    isBlocking?: unknown;
    threadSettings?: unknown;
    tokenUsage?: unknown;
    toModel?: unknown;
    plan?: unknown;
    explanation?: unknown;
    changes?: unknown;
    requestId?: number | string;
    willRetry?: boolean;
    error?: { message?: string; additionalDetails?: string; codexErrorInfo?: unknown };
    reason?: unknown;
    grantRoot?: unknown;
    proposedExecpolicyAmendment?: unknown;
    availableDecisions?: unknown;
    item?: { id?: string; type: string; text?: string } & Record<string, unknown>;
    turn?: {
      id: string;
      status: string;
      error?: { message: string; codexErrorInfo?: unknown };
      durationMs?: unknown;
    };
  };
  result?: {
    loginId?: unknown;
    authUrl?: unknown;
    rateLimits?: unknown;
    ordinaryUsageAllowed?: unknown;
    account?: unknown;
    instructionSources?: unknown;
    requiresOpenaiAuth?: unknown;
    data?: unknown;
    project?: unknown;
    contents?: unknown;
    originCallId?: unknown;
    content?: unknown;
    structuredContent?: unknown;
    isError?: unknown;
    _meta?: unknown;
    config?: {
      model?: unknown;
      model_reasoning_effort?: unknown;
      review_model?: unknown;
      model_reasoning_summary?: unknown;
      developer_instructions?: unknown;
      plugins?: Record<string, { enabled?: boolean }>;
      mcp_servers?: Record<string, unknown>;
      model_provider?: unknown;
      openai_base_url?: unknown;
      model_providers?: Record<
        string,
        {
          base_url?: unknown;
          env_key?: unknown;
          stream_idle_timeout_ms?: unknown;
          wire_api?: unknown;
          requires_openai_auth?: unknown;
        }
      >;
      model_catalog_json?: unknown;
      tools?: ToolsConfig;
      features?: {
        mcp_lazy_stdio_startup?: boolean;
        default_mode_request_user_input?: boolean;
      };
    };
    // Memory preflight projects only the relevant fields from these config RPCs.
    origins?: unknown;
    layers?: unknown;
    requirements?: unknown;
    enablement?: unknown;
    model?: unknown;
    modelProvider?: unknown;
    reasoningEffort?: unknown;
    collaborationMode?: unknown;
    disabledPluginIds?: unknown;
    nextCursor?: unknown;
    turnsBackwardsCursor?: unknown;
    plugin?: unknown;
    marketplaces?: unknown;
    marketplaceLoadErrors?: unknown;
    thread?: {
      id: string;
      updatedAt?: number;
      parentThreadId?: unknown;
      // Persisted attachment owner, not fork or subagent ancestry.
      attachedToThreadId?: unknown;
      source?: unknown;
      status?: unknown;
      projectId?: string | null;
      modelProvider?: unknown;
      environments?: unknown;
      turns?: unknown;
      model?: unknown;
      reasoningEffort?: unknown;
      ephemeral?: boolean;
      archived?: boolean;
      cwd?: string;
    };
    turn?: { id: string; startedAt?: unknown };
    reviewThreadId?: unknown;
    turnId?: string;
    status?: string;
    cwd?: string;
    sandbox?: { type?: string; networkAccess?: boolean };
    approvalPolicy?: unknown;
    approvalsReviewer?: unknown;
    activePermissionProfile?: unknown;
    runtimeWorkspaceRoots?: unknown;
  };
  error?: { message: string };
};

export type CommandApprovalDecision =
  | "accept"
  | "decline"
  | "acceptForSession"
  | {
      acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] };
    };
export type FileApprovalReply = (decision: "accept" | "decline") => void;
export type UserInputReply = (answers?: Record<string, { answers: string[] }>) => boolean;
type AppServer = {
  configuredTextModel?: unknown;
  configuredReviewModel?: unknown;
  textIsolationConfig?: { mcp_servers: object; plugins: object };
  revalidateComputerReviewer?(): Promise<boolean>;
  resumeSummary?: EngineOverrides["model_reasoning_summary"];
  toolRoutingInstructions?: string;
  guiPlugins?: string[];
  guiServers?: string[];
  streamIdleKey?: string;
  defaultPlanTool?: true;
  defaultQuestionTool?: true;
  eagerLocalMcp?: true;
  privateProvider?: {
    profileId: string;
    model: string;
    savedModel?: string;
    models: string[];
    providerId: string;
    computerRecipientBinding: string;
    computerRecipientLabel: string;
  };
  configuredProviderId?: string;
  computerProvider?(id: string): { endpoint: string; native: boolean } | undefined;
  request(
    this: void,
    method: string,
    params: object,
    responseSignal?: AbortSignal,
  ): Promise<Packet["result"]>;
  close(): Promise<void>;
};

export async function checkProviderSource(
  workspace: string,
  binary?: string,
  owner?: AbortSignal,
  resumeThreadId?: string,
) {
  const timeout = AbortSignal.timeout(15000);
  const signal = owner ? AbortSignal.any([owner, timeout]) : timeout;
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const config = (await server.request("config/read", { cwd: workspace, includeLayers: false }))
      ?.config;
    if (!config || !Object.hasOwn(config, "model_provider"))
      throw new Error("无法核对项目供应商配置。");
    if (hasCcsMarker(config))
      throw new Error("此项目包含 CC Switch 配置，请跟随 Codex 并在 CC Switch 中管理供应商。");
    if (resumeThreadId) {
      const saved = (
        await server.request("thread/read", { threadId: resumeThreadId, includeTurns: false })
      )?.thread;
      if (saved?.id !== resumeThreadId || typeof saved.modelProvider !== "string")
        throw new Error("无法核对已保存会话，未发送消息。");
      return {
        providerId: saved.modelProvider,
        model: typeof saved.model === "string" ? saved.model : undefined,
      };
    }
  } finally {
    await server.close();
  }
}

type AppServerOptions = {
  resumeThreadId?: string;
  engineOverrides?: EngineOverrides;
  binary?: string;
  workspace: string;
  onUserInput?: (packet: Packet, reply: UserInputReply) => void;
  onDesktopElicitation?: (packet: Packet, signal: AbortSignal) => Promise<boolean>;
  onDesktopToolCall?: (params: unknown, signal: AbortSignal) => Promise<DesktopToolResult>;
  onCommandApproval?: (
    packet: Packet,
    reply: (decision: CommandApprovalDecision) => void,
    signal: AbortSignal,
  ) => void;
  onFileApproval?: (packet: Packet, reply: FileApprovalReply) => void;
  onNotification: (packet: Packet) => void;
  onDisconnect: (error: Error) => void;
  signal?: AbortSignal;
  conversation?: true;
  ownsConversationRequest?: (packet: Packet) => boolean;
  officeCatalog?: true;
  planDefaults?: boolean;
  defaultModeQuestions?: boolean;
  reviewProviderId?: string;
  purpose?:
    | "a2a-inbound"
    | "computer-action-review"
    | "cli-update-probe"
    | "mobile-thread-creation"
    | "effective-policy"
    | "auto-review-prerequisites"
    | "thread-preview"
    | "thread-history"
    | "thread-body-search"
    | "mcp-directory"
    | "mcp-app"
    | "plan-discovery"
    | "resource-discovery"
    | "plugin-browse";
};

export async function openAppServer(options: AppServerOptions): Promise<AppServer> {
  if (
    (options.conversation ||
      options.officeCatalog ||
      options.purpose === "resource-discovery" ||
      options.purpose === "plugin-browse") &&
    (await hasBundledOfficeRuntime().catch(() => false))
  ) {
    let office: Awaited<ReturnType<typeof prepareOfficeLaunch>>;
    try {
      const { file, prefix } = resolveCodexCommand(options.binary);
      office = await prepareOfficeLaunch(
        file,
        prefix,
        resolve(options.workspace),
        options.signal,
        (signal) =>
          startAppServer({
            workspace: options.workspace,
            binary: options.binary,
            signal,
            onNotification() {},
            onDisconnect() {},
          }),
      );
    } catch {
      // Discovery is optional and must not interrupt the rest of the workbench.
    }
    options.signal?.throwIfAborted();
    return startAppServer(options, office);
  }
  return startAppServer(options);
}

async function startAppServer(
  options: AppServerOptions,
  office?: Awaited<ReturnType<typeof prepareOfficeLaunch>>,
): Promise<AppServer> {
  const { binary, workspace, onNotification, onDisconnect, signal } = options;
  const diagnostic = options.purpose === "auto-review-prerequisites";
  const computerReview = options.purpose === "computer-action-review";
  const isolatedText = computerReview || options.purpose === "a2a-inbound";
  const updateProbe = options.purpose === "cli-update-probe";
  const mobileCreation = options.purpose === "mobile-thread-creation";
  const resourceDiscovery = options.purpose === "resource-discovery";
  const pluginBrowse = options.purpose === "plugin-browse";
  const planDiscovery = options.purpose === "plan-discovery";
  const threadPreview = options.purpose === "thread-preview";
  const bodySearch = options.purpose === "thread-body-search";
  const readOnlyThread = threadPreview || options.purpose === "thread-history";
  const { file, prefix } = resolveCodexCommand(binary);
  const cwd = resolve(workspace);
  const cancelled = () => new Error("Codex App Server cancelled", { cause: signal?.reason });
  try {
    signal?.throwIfAborted();
    // Only diagnostics need an independently verified engine version. For normal
    // clients the App Server handshake directly verifies that the engine can start.
    if (diagnostic) {
      const { stdout } = await exec(file, [...prefix, "--version"], {
        cwd,
        env: engineEnvironment(false),
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
        killSignal: "SIGKILL",
        signal,
      });
      signal?.throwIfAborted();
      if (stdout.trim() !== "codex-cli 0.172.0")
        throw new UnsupportedDiagnosticEngineVersion("Unexpected Codex diagnostic engine version");
    }
  } catch (error) {
    if (!signal?.aborted) throw error;
    const reason = cancelled();
    onDisconnect(reason);
    throw reason;
  }

  const store =
    options.conversation || isolatedText || mobileCreation || options.purpose === "effective-policy"
      ? desktopProviderStore()
      : undefined;
  const profile = store?.active();
  const saved =
    profile && !computerReview
      ? await checkProviderSource(cwd, binary, signal, options.resumeThreadId)
      : undefined;
  const providerConfig =
    store && profile
      ? await store.launch(profile, computerReview ? options.reviewProviderId : saved?.providerId)
      : undefined;
  signal?.throwIfAborted();
  const engineEnv = engineEnvironment(!updateProbe && !providerConfig);
  const overrides = engineOverrideArgs(options.engineOverrides);
  const launch = providerConfig && connectProvider(providerConfig);
  const childEnv = updateProbe
    ? { ...engineEnv, CODEX_HOME: cwd }
    : { ...engineEnv, ...launch?.env, ...office?.env };
  const child = (() => {
    try {
      return spawn(
        file,
        [...prefix, ...(launch?.args ?? []), ...overrides, ...(office?.args ?? []), "app-server"],
        {
          env: childEnv,
          cwd,
          windowsHide: true,
          // Engine diagnostics may echo submitted input; do not forward them to the host log.
          stdio: ["pipe", "pipe", "ignore"],
        },
      );
    } catch (error) {
      launch?.close?.();
      throw error;
    }
  })();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map<
    number,
    {
      method: string;
      resolve: (result: Packet["result"]) => void;
      reject: (error: Error) => void;
      detach: () => void;
    }
  >();
  const serverRequests = new Map<
    string | number,
    { threadId?: string; cancel?: () => void; desktopTool?: true }
  >();
  const commandIds = new Set<string | number>();
  const finishedToolRequestIds = new Set<string | number>();
  let pendingToolRequests = 0;
  let nextId = 0;
  let stopped: Error | undefined;
  let cleanup: Promise<void>;
  const childClosed = new Promise<void>((done) => child.once("close", () => done()));
  const abort = () => disconnect(cancelled());

  function rememberFinishedToolRequest(id: string | number) {
    finishedToolRequestIds.add(id);
    if (finishedToolRequestIds.size > 4096) {
      const oldest = finishedToolRequestIds.values().next();
      if (!oldest.done) finishedToolRequestIds.delete(oldest.value);
    }
  }

  function stop(reason: Error, unexpected: boolean) {
    if (stopped) return;
    stopped = reason;
    launch?.close?.();
    signal?.removeEventListener("abort", abort);
    for (const entry of pending.values()) {
      entry.detach();
      entry.reject(reason);
    }
    pending.clear();
    for (const entry of serverRequests.values()) entry.cancel?.();
    serverRequests.clear();
    lines.close();
    // Allow EOF to shut down the server, then bound the wait even if a descendant holds a pipe.
    cleanup = new Promise<void>((done) => {
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      const deadline = setTimeout(() => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.unref();
        done();
      }, 4000);
      void childClosed.then(() => {
        clearTimeout(force);
        clearTimeout(deadline);
        done();
      });
      child.stdin.end();
      if (unexpected) child.kill("SIGKILL");
    });
    if (unexpected) onDisconnect(reason);
  }

  function disconnect(error: Error) {
    stop(error, true);
  }

  function close() {
    stop(new Error("Codex App Server closed"), false);
    return cleanup;
  }

  function write(line: string) {
    try {
      child.stdin.write(line + "\n");
    } catch (error) {
      disconnect(error instanceof Error ? error : new Error(String(error)));
    }
  }

  async function request(
    method: string,
    params: object,
    responseSignal?: AbortSignal,
  ): Promise<Packet["result"]> {
    if (stopped) throw stopped;
    responseSignal?.throwIfAborted();
    if (
      isolatedText &&
      ![
        "initialize",
        "config/read",
        "account/read",
        "thread/start",
        "turn/start",
        "thread/unsubscribe",
      ].includes(method)
    )
      throw new Error("Unsupported isolated text method");
    if (
      mobileCreation &&
      !["initialize", "config/read", "thread/start", "thread/name/set"].includes(method)
    )
      throw new Error("Unsupported mobile thread creation method");
    if (updateProbe && method !== "initialize" && method !== "config/read")
      throw new Error("Unsupported CLI update probe method");
    if (
      options.purpose === "effective-policy" &&
      !["initialize", "config/read", "configRequirements/read"].includes(method)
    )
      throw new Error("Unsupported engine configuration read");
    if (
      diagnostic &&
      method !== "initialize" &&
      method !== "config/read" &&
      method !== "windowsSandbox/readiness"
    )
      throw new Error("Unsupported Codex diagnostic method");
    if (
      resourceDiscovery &&
      method !== "initialize" &&
      method !== "skills/list" &&
      method !== "app/list" &&
      method !== "plugin/list"
    )
      throw new Error("Unsupported resource discovery method");
    if (
      pluginBrowse &&
      ![
        "initialize",
        "plugin/list",
        "plugin/installed",
        "plugin/read",
        "plugin/skill/read",
      ].includes(method)
    )
      throw new Error("Unsupported plugin browse method");
    if (
      options.purpose === "mcp-directory" &&
      method !== "initialize" &&
      method !== "mcpServerStatus/list"
    )
      throw new Error("Unsupported MCP inventory method");
    if (planDiscovery && method !== "initialize" && method !== "collaborationMode/list")
      throw new Error("Unsupported Plan discovery method");
    if (
      options.purpose === "mcp-app" &&
      ![
        "initialize",
        "thread/read",
        "thread/list",
        "thread/resume",
        "mcpServerStatus/list",
        "mcpServer/resource/read",
        "mcpServer/tool/call",
      ].includes(method)
    )
      throw new Error("Unsupported MCP app request");
    if (bodySearch && !["initialize", "thread/list", "thread/turns/list"].includes(method))
      throw new Error("Unsupported conversation search request");
    if (
      readOnlyThread &&
      method !== "initialize" &&
      method !== "thread/list" &&
      !(
        options.purpose === "thread-history" &&
        ((method === "thread/read" && "includeTurns" in params && params.includeTurns === false) ||
          (method === "thread/turns/list" &&
            "limit" in params &&
            typeof params.limit === "number" &&
            Number.isInteger(params.limit) &&
            params.limit > 0 &&
            params.limit <= 12 &&
            "sortDirection" in params &&
            params.sortDirection === "desc" &&
            "itemsView" in params &&
            params.itemsView === "full"))
      ) &&
      !(method === "thread/read" && "includeTurns" in params && params.includeTurns === true)
    )
      throw new Error("Unsupported read-only Codex thread method");
    const id = ++nextId;
    const line = JSON.stringify({ id, method, params });
    // A toJSON callback can close the transport before this receipt is registered.
    if (stopped) throw stopped;
    return new Promise((resolve, reject) => {
      // Abandon the local receipt only. The engine may already have applied the request.
      const abandon = () => {
        if (!pending.delete(id)) return;
        detach();
        reject(responseSignal?.reason);
      };
      const detach = () => responseSignal?.removeEventListener("abort", abandon);
      pending.set(id, { method, resolve, reject, detach });
      responseSignal?.addEventListener("abort", abandon, { once: true });
      // Serializing params can invoke a caller-controlled toJSON callback.
      if (responseSignal?.aborted) abandon();
      else write(line);
    });
  }

  child.once("error", disconnect);
  child.once("exit", (code, signal) => {
    disconnect(new Error(`Codex App Server exited (${signal ?? code})`));
  });
  child.stdin.on("error", disconnect);
  if (isolatedText || threadPreview || bodySearch || pluginBrowse) {
    let outputBytes = 0;
    const outputLimit = (bodySearch || pluginBrowse ? 16 : 8) * 1024 * 1024;
    child.stdout.prependListener("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > outputLimit)
        disconnect(
          new Error(
            bodySearch
              ? "Conversation search output limit reached"
              : pluginBrowse
                ? "Codex plugin browse exceeded its output limit"
                : "Codex thread preview exceeded its output limit",
          ),
        );
    });
  }
  lines.on("error", disconnect);
  lines.once("close", () => disconnect(new Error("Codex App Server closed stdout")));
  lines.on("line", (line: string) => {
    if (stopped) return;
    try {
      const packet: Packet = JSON.parse(line);
      if (packet.method) {
        if (isolatedText) {
          if (packet.id !== undefined)
            disconnect(new Error("Isolated text session requested a tool"));
          else onNotification(packet);
          return;
        }
        if (options.purpose === "effective-policy") {
          if (packet.id !== undefined)
            disconnect(new Error("Unexpected engine configuration request"));
          else if (packet.method === "configWarning") onNotification(packet);
          return;
        }
        if (
          mobileCreation ||
          readOnlyThread ||
          bodySearch ||
          planDiscovery ||
          resourceDiscovery ||
          pluginBrowse ||
          options.purpose === "mcp-directory"
        ) {
          if (packet.id !== undefined)
            disconnect(new Error("Unexpected read-only Codex thread request"));
          return;
        }
        if (diagnostic) {
          // A diagnostic has no approval owner. Do not forward or answer server requests.
          if (packet.id !== undefined) disconnect(new Error("Unexpected Codex diagnostic request"));
          return;
        }
        if (packet.id === undefined) {
          const id = packet.params?.requestId;
          if (
            packet.method === "serverRequest/resolved" &&
            id !== undefined &&
            serverRequests.get(id)?.threadId === packet.params?.threadId
          ) {
            const owner = serverRequests.get(id);
            serverRequests.delete(id);
            owner?.cancel?.();
          }
          onNotification(packet);
        } else if (packet.method === "item/tool/call") {
          const id = packet.id;
          if (
            (typeof id !== "string" && !Number.isSafeInteger(id)) ||
            (typeof id === "string" && (!id.length || id.length > 256))
          )
            throw new Error("Invalid App Server tool request ID");
          const existing = serverRequests.get(id);
          if (finishedToolRequestIds.has(id) || existing?.desktopTool) return;
          if (existing) throw new Error("Duplicate App Server request ID");
          if (
            !options.onDesktopToolCall ||
            pendingToolRequests >= 16 ||
            options.ownsConversationRequest?.(packet) === false
          ) {
            rememberFinishedToolRequest(id);
            write(JSON.stringify({ id, result: unavailableDesktopTool }));
            return;
          }
          const lifetime = new AbortController();
          const requestOwner = {
            threadId: packet.params?.threadId,
            desktopTool: true as const,
            cancel: () => {
              pendingToolRequests--;
              rememberFinishedToolRequest(id);
              lifetime.abort();
            },
          };
          serverRequests.set(id, requestOwner);
          pendingToolRequests++;
          const respond = (result: DesktopToolResult) => {
            if (stopped || serverRequests.get(id) !== requestOwner) return;
            serverRequests.delete(id);
            requestOwner.cancel();
            write(JSON.stringify({ id, result }));
          };
          void options
            .onDesktopToolCall(packet.params, lifetime.signal)
            .then(respond, () => respond(unavailableDesktopTool));
        } else if (
          (typeof packet.id !== "string" && !Number.isSafeInteger(packet.id)) ||
          serverRequests.has(packet.id) ||
          finishedToolRequestIds.has(packet.id)
        ) {
          throw new Error("Invalid or duplicate App Server request ID");
        } else if (
          options.ownsConversationRequest?.(packet) === false &&
          (packet.method === "item/tool/requestUserInput" ||
            packet.method === "mcpServer/elicitation/request" ||
            packet.method === "item/commandExecution/requestApproval" ||
            packet.method === "item/fileChange/requestApproval")
        ) {
          const result =
            packet.method === "mcpServer/elicitation/request"
              ? { action: "decline", content: null, _meta: null }
              : { decision: "decline" };
          write(
            JSON.stringify(
              packet.method === "item/tool/requestUserInput"
                ? { id: packet.id, error: { code: -32602, message: "User input is unavailable" } }
                : { id: packet.id, result },
            ),
          );
        } else if (packet.method === "item/tool/requestUserInput" && options.onUserInput) {
          const id = packet.id;
          const requestOwner = { threadId: packet.params?.threadId };
          serverRequests.set(id, requestOwner);
          options.onUserInput(packet, (answers) => {
            if (stopped || serverRequests.get(id) !== requestOwner) return false;
            serverRequests.delete(id);
            write(
              JSON.stringify(
                answers
                  ? { id, result: { answers } }
                  : { id, error: { code: -32602, message: "User input is unavailable" } },
              ),
            );
            return !stopped;
          });
        } else if (
          packet.method === "mcpServer/elicitation/request" &&
          options.onDesktopElicitation
        ) {
          const id = packet.id;
          if (commandIds.has(id) || commandIds.size >= 4096)
            throw new Error("Duplicate or excessive approval request IDs");
          commandIds.add(id);
          const lifetime = new AbortController();
          const owner = { threadId: packet.params?.threadId, cancel: () => lifetime.abort() };
          serverRequests.set(id, owner);
          const respond = (accept: boolean) => {
            if (stopped || serverRequests.get(id) !== owner) return;
            serverRequests.delete(id);
            lifetime.abort();
            write(
              JSON.stringify({
                id,
                result: {
                  action: accept ? "accept" : "decline",
                  content: accept ? {} : null,
                  _meta: null,
                },
              }),
            );
          };
          void options
            .onDesktopElicitation(packet, lifetime.signal)
            .then(respond, () => respond(false));
        } else if (
          packet.method === "item/commandExecution/requestApproval" &&
          options.onCommandApproval
        ) {
          const id = packet.id;
          if (commandIds.has(id) || commandIds.size >= 4096)
            throw new Error("Duplicate or excessive command approval request IDs");
          commandIds.add(id);
          const lifetime = new AbortController();
          const requestOwner = {
            threadId: packet.params?.threadId,
            cancel: () => lifetime.abort(),
          };
          serverRequests.set(id, requestOwner);
          options.onCommandApproval(
            packet,
            (decision) => {
              if (stopped || signal?.aborted || serverRequests.get(id) !== requestOwner) return;
              serverRequests.delete(id);
              lifetime.abort();
              write(JSON.stringify({ id, result: { decision } }));
            },
            lifetime.signal,
          );
        } else if (packet.method === "item/fileChange/requestApproval" && options.onFileApproval) {
          const id = packet.id;
          const requestOwner = { threadId: packet.params?.threadId };
          serverRequests.set(id, requestOwner);
          options.onFileApproval(packet, (decision) => {
            if (stopped || serverRequests.get(id) !== requestOwner) return;
            serverRequests.delete(id);
            write(JSON.stringify({ id, result: { decision } }));
          });
        } else if (packet.method === "item/permissions/requestApproval") {
          // No additional filesystem or network permissions, even for this turn.
          write(JSON.stringify({ id: packet.id, result: { permissions: {}, scope: "turn" } }));
        } else if (
          packet.method === "item/commandExecution/requestApproval" ||
          packet.method === "item/fileChange/requestApproval"
        ) {
          write(JSON.stringify({ id: packet.id, result: { decision: "decline" } }));
        } else if (
          packet.method === "execCommandApproval" ||
          packet.method === "applyPatchApproval"
        ) {
          write(JSON.stringify({ id: packet.id, result: { decision: "abort" } }));
        } else {
          write(
            JSON.stringify({
              id: packet.id,
              error: { code: -32601, message: `Unsupported request: ${packet.method}` },
            }),
          );
        }
      } else if (typeof packet.id === "number") {
        const entry = pending.get(packet.id);
        if (!entry) return;
        pending.delete(packet.id);
        entry.detach();
        if (packet.error) {
          const message = packet.error.message;
          entry.reject(
            new Error(
              `${entry.method}: ${typeof message === "string" && !/data:image\//i.test(message) ? message : "App Server request failed"}`,
            ),
          );
        } else {
          if (
            /^(?:config\/.*write|plugins?\/(?:install|uninstall)|marketplace\/(?:add|remove|upgrade))$/.test(
              entry.method,
            )
          )
            invalidateOfficePreparation();
          entry.resolve(packet.result);
        }
      }
    } catch (error) {
      // JSON parse errors can include excerpts from the raw packet (including history).
      disconnect(
        error instanceof SyntaxError
          ? new Error("Malformed App Server response")
          : error instanceof Error
            ? error
            : new Error("Invalid App Server response"),
      );
    }
  });
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(
    () => disconnect(new Error("Codex App Server initialize timed out")),
    15000,
  );
  try {
    if (signal?.aborted) abort();
    await request("initialize", {
      clientInfo: { name: "codexBun", version: desktop.version },
      capabilities: { experimentalApi: true },
    });
    if (stopped) throw stopped;
    write(JSON.stringify({ method: "initialized" }));
    if (stopped) throw stopped;
    const configRead =
      launch || isolatedText || options.planDefaults || options.conversation
        ? await request("config/read", { cwd, includeLayers: false })
        : undefined;
    const config = configRead?.config;
    const textIsolationConfig =
      isolatedText && config
        ? {
            mcp_servers: Object.fromEntries(
              Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
            ),
            plugins: Object.fromEntries(
              Object.keys(config.plugins ?? {}).map((name) => [name, { enabled: false }]),
            ),
          }
        : undefined;
    const snapshot = (value: unknown) =>
      createHash("sha256")
        .update(
          JSON.stringify(value ?? null, (_key, item: unknown) =>
            item && typeof item === "object" && !Array.isArray(item)
              ? Object.fromEntries(
                  Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
                )
              : item,
          ),
        )
        .digest("hex");
    const reviewConfigSnapshot = computerReview ? snapshot(config) : undefined;
    const reviewLaunchSnapshot = computerReview ? snapshot(providerConfig) : undefined;
    const reviewEnvironment = computerReview ? snapshot(engineEnvironment(!launch)) : undefined;
    async function revalidateComputerReviewer() {
      if (!computerReview || !textIsolationConfig) return false;
      const currentStore = desktopProviderStore();
      const currentProfile = currentStore?.active();
      if (currentProfile?.id !== profile?.id) return false;
      const currentLaunch = currentProfile
        ? await currentStore?.launch(currentProfile, options.reviewProviderId)
        : undefined;
      if (
        snapshot(currentLaunch) !== reviewLaunchSnapshot ||
        snapshot(engineEnvironment(!currentLaunch)) !== reviewEnvironment
      )
        return false;
      const current = await request("config/read", { cwd, includeLayers: false });
      return snapshot(current?.config) === reviewConfigSnapshot;
    }
    const configuredProviderId =
      ((options.conversation && store) || options.purpose === "a2a-inbound") &&
      config &&
      Object.hasOwn(config, "model_provider")
        ? (typeof config.model_provider === "string" && config.model_provider) || "openai"
        : undefined;
    // The engine restores a saved summary ahead of child config unless the
    // resume request also supplies the key. Use the actual startup receipt.
    const resumeSummary =
      options.engineOverrides &&
      engineChoices.model_reasoning_summary.find(
        (value) => value === config?.model_reasoning_summary,
      );
    // Feature requirements apply separately from config/read. Consult them before
    // filling an unset preference with a per-thread default.
    const lazyMcp = "mcp_lazy_stdio_startup";
    const questionTool = "default_mode_request_user_input";
    const origins = configRead?.origins;
    const canDefaultMcp =
      options.conversation &&
      config?.features?.[lazyMcp] === true &&
      typeof origins === "object" &&
      origins !== null &&
      !Object.hasOwn(origins, `features.${lazyMcp}`);
    const configuredQuestions = config?.features?.[questionTool];
    let toolEnabled = config?.tools?.experimental_request_user_input?.enabled;
    if (
      options.defaultModeQuestions &&
      configuredQuestions !== false &&
      toolEnabled === undefined &&
      typeof origins === "object" &&
      origins !== null &&
      Object.hasOwn(origins, "tools.experimental_request_user_input.enabled")
    ) {
      // Some engines omit this key from the typed tools view but still return its origin.
      const layered = await request("config/read", { cwd, includeLayers: true }).catch(
        () => undefined,
      );
      const layers = Array.isArray(layered?.layers)
        ? (layered.layers as ({
            disabledReason?: string;
            config?: { tools?: ToolsConfig };
          } | null)[])
        : [];
      toolEnabled =
        layered?.config?.tools?.experimental_request_user_input?.enabled ??
        layers
          .filter((layer) => !layer?.disabledReason)
          .map((layer) => layer?.config?.tools?.experimental_request_user_input?.enabled)
          .find((enabled) => typeof enabled === "boolean") ??
        false; // An explicit setting exists; do not opt in if its value cannot be verified.
    }
    const canDefaultQuestions =
      options.defaultModeQuestions &&
      config &&
      configuredQuestions !== false &&
      toolEnabled !== false;
    const requirements =
      canDefaultMcp || canDefaultQuestions
        ? (await request("configRequirements/read", {}).catch(() => undefined))?.requirements
        : undefined;
    // Optional configuration RPCs may fail, but a disconnected server is never ready.
    if (stopped) throw stopped;
    const configuredRequirements =
      requirements && typeof requirements === "object" && "featureRequirements" in requirements
        ? requirements.featureRequirements
        : undefined;
    const featureRequirements =
      configuredRequirements && typeof configuredRequirements === "object"
        ? (configuredRequirements as Record<string, unknown>)
        : undefined;
    const hasFeatureRequirementsReceipt =
      requirements === null || configuredRequirements === null || Boolean(featureRequirements);
    const eagerLocalMcp =
      canDefaultMcp &&
      hasFeatureRequirementsReceipt &&
      (!featureRequirements || !Object.hasOwn(featureRequirements, lazyMcp));
    const guideDefaultQuestions =
      canDefaultQuestions &&
      hasFeatureRequirementsReceipt &&
      featureRequirements?.[questionTool] !== false;
    const defaultQuestionTool =
      guideDefaultQuestions &&
      configuredQuestions !== true &&
      featureRequirements?.[questionTool] !== true;
    const routing =
      options.conversation && config
        ? {
            guiPlugins: [
              ...new Set([
                desktopPluginId,
                "computer-use@openai-bundled",
                ...Object.keys(config.plugins ?? {}),
              ]),
            ].filter((id) => unsupportedGuiResource(id) && /^[a-z0-9_-]+@[a-z0-9_-]+$/iu.test(id)),
            guiServers: Object.keys(config.mcp_servers ?? {}).filter(
              (id) => unsupportedGuiResource(id) && /^[a-z0-9_-]+$/iu.test(id),
            ),
            toolRoutingInstructions: [
              typeof config.developer_instructions === "string"
                ? config.developer_instructions
                : "",
              "In CodexBun, use the available CodexBun host tools for project discovery, chat sharing, migration and archiving. For @theme-create and subsequent CodexBun theme refinements, use the built-in theme_create tool in this conversation. If it is missing, explain that it requires an enabled tool and a writable new desktop project chat. Never edit theme files manually. Use the shell for ordinary commands and filesystem work. If a requested host operation is unavailable, report that limitation.",
              guideDefaultQuestions
                ? "In Default mode, follow the current turn instructions for questions if the host clarify tool is available. Otherwise, proactively use request_user_input only if available and an optional answer would materially improve the result. If unanswered, proceed with reasonable assumptions. If you cannot safely continue without input, ask one concise plain-text question instead. Use the approval flow for permissions and escalations."
                : "",
            ]
              .filter(Boolean)
              .join("\n\n"),
          }
        : {};
    // Only override a declared provider on this conversation. Never create an
    // incomplete built-in provider or write to the shared Codex configuration.
    const provider =
      configuredProviderId &&
      /^[a-zA-Z0-9_-]+$/.test(configuredProviderId) &&
      Object.hasOwn(config?.model_providers ?? {}, configuredProviderId)
        ? config?.model_providers?.[configuredProviderId]
        : undefined;
    const defaults = {
      ...(options.purpose === "a2a-inbound" && { configuredTextModel: config?.model }),
      ...(provider?.base_url &&
      typeof provider.base_url === "string" &&
      provider.stream_idle_timeout_ms == null
        ? { streamIdleKey: `model_providers.${configuredProviderId}.stream_idle_timeout_ms` }
        : {}),
      ...(options.planDefaults &&
        config &&
        typeof config.tools?.update_plan?.enabled !== "boolean" && {
          defaultPlanTool: true as const,
        }),
      ...(eagerLocalMcp && { eagerLocalMcp: true as const }),
      ...(defaultQuestionTool && { defaultQuestionTool: true as const }),
    };
    if (launch && profile) {
      const entry = config?.model_providers?.[launch.providerId];
      if (
        config?.model_provider !== launch.providerId ||
        config?.model !== launch.model ||
        entry?.base_url !== launch.baseUrl ||
        entry?.env_key !== launch.envKey ||
        entry?.wire_api !== "responses" ||
        entry?.requires_openai_auth !== false
      )
        throw new Error("引擎未加载所选私有供应商。");
      return {
        request,
        close,
        ...defaults,
        ...routing,
        resumeSummary,
        configuredProviderId,
        configuredReviewModel: config?.review_model,
        textIsolationConfig,
        revalidateComputerReviewer,
        privateProvider: {
          profileId: profile.id,
          providerId: launch.providerId,
          model: launch.model,
          models: launch.models,
          computerRecipientBinding: createHash("sha256")
            .update(JSON.stringify(["computer-recipient-v1", profile.id, profile.baseUrl]))
            .digest("hex"),
          computerRecipientLabel: profile.name + "（" + new URL(profile.baseUrl).host + "）",
          savedModel:
            saved?.providerId === launch.providerId &&
            saved.model &&
            launch.models.includes(saved.model)
              ? saved.model
              : undefined,
        },
      };
    }
    return {
      request,
      close,
      ...defaults,
      ...routing,
      resumeSummary,
      configuredProviderId,
      configuredReviewModel: config?.review_model,
      textIsolationConfig,
      revalidateComputerReviewer,
      computerProvider(id) {
        if (
          (!options.conversation && !computerReview) ||
          !config ||
          !/^[a-z0-9_.-]{1,100}$/iu.test(id)
        )
          return;
        const builtin = id === "openai" && !Object.hasOwn(config.model_providers ?? {}, "openai");
        const envBase = Object.entries(childEnv).find(
          ([key]) => key.toUpperCase() === "OPENAI_BASE_URL",
        )?.[1];
        const address = builtin
          ? (config.openai_base_url ?? envBase ?? "https://api.openai.com/v1")
          : Object.hasOwn(config.model_providers ?? {}, id)
            ? config.model_providers?.[id]?.base_url
            : undefined;
        if (typeof address !== "string" || address.length > 512) return;
        const url = URL.parse(address);
        if (
          !url ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          (url.protocol !== "https:" &&
            !(
              url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
            ))
        )
          return;
        // Do not infer an exact receiving endpoint from conflicting startup overrides.
        if (builtin && envBase && config.openai_base_url && envBase !== config.openai_base_url)
          return;
        const endpoint = url.href.replace(/\/+$/, "");
        return { endpoint, native: builtin && endpoint === "https://api.openai.com/v1" };
      },
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
