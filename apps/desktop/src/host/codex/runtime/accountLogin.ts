import { openAppServer } from "../client/appServer.ts";
import { hasCcsMarker } from "../providers/providerStore.ts";

export function officialProvider(
  config?: Parameters<typeof hasCcsMarker>[0] & {
    model_providers?: object;
    openai_base_url?: unknown;
  },
) {
  return (
    !!config &&
    Object.hasOwn(config, "model_provider") &&
    !hasCcsMarker(config) &&
    (config.model_provider == null || config.model_provider === "openai") &&
    !Object.hasOwn(config.model_providers ?? {}, "openai") &&
    !config.openai_base_url &&
    !Object.entries(process.env).some(
      ([name, value]) => name.toUpperCase() === "OPENAI_BASE_URL" && value,
    )
  );
}

// Only one browser authorization may update the shared Codex account at a time.
let occupied = false;
export function createAccountLogin(
  binary: string | undefined,
  owner: AbortSignal,
  openBrowser: (url: string) => boolean,
) {
  let pending: { attempt: string; controller: AbortController } | undefined;
  return {
    cancel(attempt: string) {
      if (pending && pending.attempt === attempt) pending.controller.abort();
    },
    async start(
      attempt: string,
      workspace: string,
      current: () => boolean,
    ): Promise<"success" | "failed" | "busy" | "changed"> {
      if (occupied) return "busy";
      if (!current() || owner.aborted || typeof attempt !== "string" || !attempt) return "changed";
      occupied = true;
      const controller = new AbortController();
      pending = { attempt, controller };
      const signal = AbortSignal.any([owner, controller.signal, AbortSignal.timeout(180000)]);
      let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
      let loginId: string | undefined;
      let earlyCompletions: Map<string, boolean> | undefined;
      let completed = false;
      const done = Promise.withResolvers<boolean>();
      const connection = new AbortController();
      const abort = () => {
        // Before receiving an ID there is no login to cancel over RPC. Interrupt
        // even a pending handshake instead of keeping all windows blocked.
        if (!loginId || owner.aborted) connection.abort();
        done.resolve(false);
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        server = await openAppServer({
          binary,
          workspace,
          signal: connection.signal,
          onDisconnect: () => done.resolve(false),
          onNotification({ method, params }) {
            if (method !== "account/login/completed" || typeof params?.loginId !== "string") return;
            if (loginId === params.loginId) done.resolve(params.success === true);
            else earlyCompletions?.set(params.loginId, params.success === true);
          },
        });
        const config = (
          await server.request("config/read", { cwd: workspace, includeLayers: false }, signal)
        )?.config;
        if (!officialProvider(config) || !current()) return "changed";
        const account = await server.request("account/read", { refreshToken: false }, signal);
        if (!current() || account?.requiresOpenaiAuth !== true || account.account !== null)
          return "changed";
        // A response and its completion can arrive in the same stdout chunk,
        // before the await continuation assigns loginId.
        earlyCompletions = new Map();
        const result = await server.request("account/login/start", { type: "chatgpt" }, signal);
        if (typeof result?.loginId !== "string" || !result.loginId) return "failed";
        loginId = result.loginId;
        const early = earlyCompletions.get(loginId);
        earlyCompletions = undefined;
        const url = typeof result.authUrl === "string" ? URL.parse(result.authUrl) : null;
        if (
          !current() ||
          signal.aborted ||
          !url ||
          url.origin !== "https://auth.openai.com" ||
          url.pathname !== "/oauth/authorize" ||
          url.username ||
          url.password ||
          (early === undefined && !openBrowser(url.href))
        )
          return "failed";
        completed = early ?? (await done.promise);
        return completed && current() && !signal.aborted ? "success" : "failed";
      } catch {
        return "failed";
      } finally {
        signal.removeEventListener("abort", abort);
        try {
          if (loginId && !completed)
            await server
              ?.request("account/login/cancel", { loginId }, AbortSignal.timeout(2000))
              .catch(() => undefined);
          await server?.close();
        } finally {
          pending = undefined;
          occupied = false;
        }
      }
    },
  };
}
