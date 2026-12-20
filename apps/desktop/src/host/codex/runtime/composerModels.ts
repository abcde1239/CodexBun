import type { ComposerCatalog, ComposerModel } from "@shared/composer/composerModel.ts";
import { desktopProviderStore, hasCcsMarker } from "../providers/providerStore.ts";
import { officialProvider } from "./accountLogin.ts";
import { modelDisplay } from "../turns/planMode.ts";
import { openAppServer } from "../client/appServer.ts";
import { diagnoseCodexCli } from "./cliDiagnostic.ts";
import { setTimeout as delay } from "node:timers/promises";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function parseModel(row: unknown): ComposerModel | undefined {
  if (!record(row) || row.hidden === true) return;
  // Model.id is a catalog identifier; turn/start expects Model.model instead.
  const id = text(row.model);
  if (!id) return;
  const efforts = new Set<string>();
  if (Array.isArray(row.supportedReasoningEfforts)) {
    for (const option of row.supportedReasoningEfforts) {
      const effort = record(option) && text(option.reasoningEffort);
      if (effort) efforts.add(effort);
    }
  }
  return {
    id,
    label: text(row.displayName) || id,
    efforts: [...efforts],
    defaultEffort: text(row.defaultReasoningEffort) || null,
    isDefault: row.isDefault === true,
  };
}

// Discovery must not start/resume a thread, publish conversation events, or bind history.
export async function fetchComposerModels(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  verifyStartup = false,
): Promise<ComposerCatalog> {
  const providers = desktopProviderStore();
  const profile = providers?.active();
  const signal = AbortSignal.any([owner, AbortSignal.timeout(30_000)]);
  let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
  let managed = false;
  try {
    server = await openAppServer({
      workspace,
      binary,
      signal,
      onNotification() {},
      onDisconnect() {},
    });
    if (profile) {
      const config = (await server.request("config/read", { cwd: workspace, includeLayers: false }))
        ?.config;
      if (!config) throw new Error("无法读取配置。");
      if (hasCcsMarker(config))
        return {
          models: [],
          privateProfile: true,
          ccsMarker: true,
          ...(verifyStartup && { startupIssue: "provider" }),
        };
      if (verifyStartup) await providers?.discover({ id: profile.id }, signal);
      signal.throwIfAborted();
      // This model is explicitly configured. A similarly named shared catalog entry
      // says nothing about the capabilities exposed by this endpoint.
      return {
        models: profile.models.map((id) => ({
          id,
          label: id,
          efforts: [],
          defaultEffort: null,
          isDefault: id === profile.model,
        })),
        privateProfile: true as const,
        configured: { model: profile.model },
      };
    }
    const readConfig = async () =>
      (
        await server!
          .request("config/read", { cwd: workspace, includeLayers: false })
          .catch(() => undefined)
      )?.config;
    const startupConfig = verifyStartup ? await readConfig() : undefined;
    managed = !!startupConfig && hasCcsMarker(startupConfig);
    if (verifyStartup && officialProvider(startupConfig)) {
      const timer = new AbortController();
      try {
        const account = await Promise.race([
          server.request("account/read", { refreshToken: false }).catch(() => undefined),
          delay(1500, undefined, { signal: timer.signal }).catch(() => undefined),
        ]);
        if (account?.requiresOpenaiAuth === true && account.account === null)
          return { models: [], startupIssue: "login" };
      } finally {
        timer.abort();
      }
    }
    const models = new Map<string, ComposerModel>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      signal.throwIfAborted();
      const page = await server.request("model/list", cursor === undefined ? {} : { cursor });
      if (!Array.isArray(page?.data)) throw new Error("Invalid model list");
      for (const row of page.data) {
        const model = parseModel(row);
        if (model && !models.has(model.id)) models.set(model.id, model);
      }
      if (page.nextCursor == null) break;
      if (typeof page.nextCursor !== "string" || seen.has(page.nextCursor))
        throw new Error("Invalid model list cursor");
      cursor = page.nextCursor;
      seen.add(cursor);
    }
    signal.throwIfAborted();
    // Project only model display fields and a known marker, never a provider table or path.
    const config = verifyStartup ? startupConfig : await readConfig();
    signal.throwIfAborted();
    const entries = [...models.values()];
    const defaultModel = entries.find((entry) => entry.isDefault);
    const id = text(config?.model) || defaultModel?.id;
    const match = id ? models.get(id) : undefined;
    const configured =
      config &&
      modelDisplay(
        id,
        config.model_reasoning_effort ??
          (match?.defaultEffort && match.efforts.includes(match.defaultEffort)
            ? match.defaultEffort
            : undefined),
      );
    const ccsMarker = !!config && hasCcsMarker(config);
    return {
      models: entries,
      ...(configured ? { configured } : {}),
      ...(ccsMarker ? { ccsMarker: true as const } : {}),
    };
  } catch {
    // Errors can contain provider diagnostics and raw protocol data; don't expose them over RPC.
    if (verifyStartup && !owner.aborted) {
      if (server)
        return {
          models: [],
          startupIssue: "provider",
          ...(managed && { ccsMarker: true as const }),
        };
      const cli = await diagnoseCodexCli(binary);
      return {
        models: [],
        startupIssue:
          cli.status === "ready"
            ? "handshake"
            : cli.missingInstallation
              ? "cli-missing"
              : "cli-unavailable",
      };
    }
    throw new Error("无法读取当前项目的模型列表。");
  } finally {
    await server?.close();
  }
}
