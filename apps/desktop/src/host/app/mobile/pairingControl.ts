import type { MobilePairingInvite, MobilePairingState } from "@codexbun/mobile-protocol/pairing";
import type {
  DesktopPairingState,
  MobilePairingControl,
} from "../../../shared/app/mobilePairing.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export function createMobilePairingControl(
  env: Environment,
  startupStatus?: () => string | undefined,
  quick?: {
    info(): DesktopPairingState["quickTunnel"];
    change: MobilePairingControl["changeQuickTunnel"];
  },
): MobilePairingControl & { commitOperation(this: void, ticket: string): Promise<void> } {
  const key = env.CODEXBUN_MOBILE_BRIDGE_KEY;
  const port = Number(env.MOBILE_PAIR_ADMIN_PORT ?? 8792);
  const unavailable: MobilePairingState = {
    available: false,
    bound: false,
    enabled: false,
    persistent: false,
  };

  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    refreshTunnel = false,
  ): Promise<T> {
    const status = startupStatus?.();
    if (status) throw new Error(status);
    if (!key || !/^[a-f\d]{64}$/i.test(key)) throw new Error("跨端配对服务未启用。");
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("配对管理端口无效。");
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(refreshTunnel ? { "x-codexbun-check-tunnel": "1" } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`配对服务返回 ${response.status}。`);
    return (await response.json()) as T;
  }

  return {
    async commitOperation(this: void, ticket) {
      const result = await request<{ committed?: unknown }>("/v1/admin/operation-commit", "POST", {
        ticket,
      });
      if (result.committed !== true) throw new Error("移动设备授权已变化。");
    },
    async changeQuickTunnel(action) {
      if (!quick) throw new Error("当前配对服务不支持切换隧道。");
      await quick.change(action);
    },
    async state(refreshTunnel = false) {
      const quickTunnel = quick?.info();
      const offline = quickTunnel ? { ...unavailable, quickTunnel } : unavailable;
      const status = startupStatus?.();
      if (status) return { ...offline, detail: status };
      if (!key) return offline;
      try {
        const state = await request<MobilePairingState>(
          "/v1/admin/state",
          "GET",
          undefined,
          refreshTunnel,
        );
        return quickTunnel ? { ...state, quickTunnel } : state;
      } catch {
        return offline;
      }
    },
    setOrigin: (origin) => request<MobilePairingState>("/v1/admin/origin", "POST", { origin }),
    invite: () => request<MobilePairingInvite>("/v1/admin/invite", "POST"),
    approve: (code, allowFull) =>
      request<{ approved: boolean }>("/v1/admin/approve", "POST", { code, allowFull }),
    setPermission: (change) => request<MobilePairingState>("/v1/admin/permissions", "POST", change),
    setPersistent: (persistent) =>
      request<MobilePairingState>("/v1/admin/settings", "POST", { persistent }),
    revoke: () => request<{ revoked: true }>("/v1/admin/revoke", "POST"),
  };
}
