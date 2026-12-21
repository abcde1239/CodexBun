import type { MobilePairingInvite, MobilePairingState } from "@codexbun/mobile-protocol/pairing";
import type {
  DesktopPairingState,
  MobilePairingControl,
} from "../../../shared/app/mobilePairing.ts";

import { privateLanOriginAddress } from "./lanAddress.ts";

type Environment = Readonly<Record<string, string | undefined>>;
type PairingResponse = Omit<MobilePairingState, "localOrigin"> & { localOrigin?: unknown };

function verifiedLan(state: PairingResponse | null, address: string): state is MobilePairingState {
  return (
    state?.available === true &&
    state.lan === true &&
    privateLanOriginAddress(state.origin) === address &&
    state.persistent === false &&
    !state.canConfigureOrigin &&
    state.localOrigin === undefined &&
    state.tunnel === undefined
  );
}

function readPairingState({
  localOrigin,
  lan: _lan,
  ...state
}: PairingResponse): MobilePairingState {
  // Accept only the reported phone listener. Never derive it from the admin
  // port, the public origin or the Host header, including on older servers.
  if (typeof localOrigin === "string" && localOrigin.length <= 22) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(localOrigin);
    if (match?.[0] === localOrigin && Number(match[1]) <= 65535) return { ...state, localOrigin };
  }
  return state;
}

export function createMobilePairingControl(
  env: Environment,
  startupStatus?: () => string | undefined,
  managed?: {
    cloudflaredUnavailable(): boolean;
    info(): DesktopPairingState["quickTunnel"];
    change: MobilePairingControl["changeQuickTunnel"];
    lanInfo(): DesktopPairingState["lanControl"];
    lanAddress(): string | undefined;
    revision(): number;
    changeLan(
      action: Parameters<MobilePairingControl["changeLan"]>[0],
      verify: (address: string) => Promise<boolean>,
    ): Promise<void>;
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

  let writes = 0;
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    refreshTunnel = false,
    lanHandshake = false,
  ): Promise<T> {
    const status = startupStatus?.();
    if (status && !lanHandshake) throw new Error(status);
    if (!key || !/^[a-f\d]{64}$/i.test(key)) throw new Error("跨端配对服务未启用。");
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("配对管理端口无效。");
    const revision = managed?.revision();
    if (method !== "GET") writes++;
    try {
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
      const value = (await response.json()) as T;
      if (revision !== managed?.revision()) throw new Error("连接方式已改变，请刷新状态。");
      return value;
    } finally {
      if (method !== "GET") writes--;
    }
  }

  async function requestState(path: string, method: string, body?: unknown, refresh = false) {
    const address = managed?.lanAddress();
    const state = await request<PairingResponse>(path, method, body, refresh && !address);
    if (address) {
      if (verifiedLan(state, address)) return state;
      throw new Error("尚未确认局域网配对状态。");
    }
    if (state.lan) throw new Error("未请求局域网配对。");
    return readPairingState(state);
  }

  function modeControls() {
    const quickTunnel = managed?.info();
    const lanControl = managed?.lanInfo();
    return { ...(quickTunnel && { quickTunnel }), ...(lanControl && { lanControl }) };
  }

  async function fixedSetting(path: string, body: unknown) {
    if (managed?.lanAddress()) throw new Error("局域网配对不会修改固定连接设置。");
    return requestState(path, "POST", body);
  }

  return {
    async commitOperation(this: void, ticket) {
      const result = await request<{ committed?: unknown }>("/v1/admin/operation-commit", "POST", {
        ticket,
      });
      if (result.committed !== true) throw new Error("移动设备授权已变化。");
    },
    async changeQuickTunnel(action) {
      if (!managed || writes) throw new Error("当前无法切换隧道，请稍后重试。");
      await managed.change(action);
    },
    async changeLan(action) {
      if (!managed || (action?.action !== "stop" && (writes || startupStatus?.())))
        throw new Error("当前无法切换局域网配对，请稍后重试。");
      await managed.changeLan(action, async (address) =>
        verifiedLan(
          await request<PairingResponse>("/v1/admin/state", "GET", undefined, false, true),
          address,
        ),
      );
    },
    async state(refreshTunnel = false) {
      const status = startupStatus?.();
      if (status)
        return {
          ...unavailable,
          ...modeControls(),
          ...(managed?.cloudflaredUnavailable()
            ? { startupFailure: "cloudflaredUnavailable" as const }
            : { detail: status }),
        };
      if (!key) return { ...unavailable, ...modeControls() };
      const revision = managed?.revision();
      try {
        const state = await requestState("/v1/admin/state", "GET", undefined, refreshTunnel);
        return { ...(revision === managed?.revision() ? state : unavailable), ...modeControls() };
      } catch {
        return { ...unavailable, ...modeControls() };
      }
    },
    setOrigin: (origin) => fixedSetting("/v1/admin/origin", { origin }),
    invite: () => request<MobilePairingInvite>("/v1/admin/invite", "POST"),
    approve: (code, allowFull) =>
      request<{ approved: boolean }>("/v1/admin/approve", "POST", { code, allowFull }),
    setPermission: (change) => requestState("/v1/admin/permissions", "POST", change),
    setPersistent: (persistent) => fixedSetting("/v1/admin/settings", { persistent }),
    revoke: () => request<{ revoked: true }>("/v1/admin/revoke", "POST"),
  };
}
