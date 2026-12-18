import type { QuickTunnelAction } from "../../../shared/app/mobilePairing.ts";
import { startManagedMobileService } from "./managedService.ts";

// Only the desktop-owned service can change mode. Never overlap two admin listeners.
export function managedPairingModes(env: NodeJS.ProcessEnv, entry?: string) {
  let service: ReturnType<typeof startManagedMobileService> | undefined;
  let active = false;
  let switching = false;
  let closed = false;
  let cooldown = 0;
  return {
    start() {
      if (!service && !closed) service = startManagedMobileService(env, entry);
    },
    status: () => (switching ? "正在切换连接方式…" : service?.status()),
    info() {
      if (!service || closed || env.MOBILE_QUICK_TUNNEL === "1") return;
      const retry = service.retryInfo();
      return {
        active,
        switching,
        missing: active && retry.missing,
        retryAt: active ? retry.retryAt : cooldown > Date.now() ? cooldown : undefined,
      };
    },
    async change(action: QuickTunnelAction) {
      if (
        !service ||
        switching ||
        closed ||
        env.MOBILE_QUICK_TUNNEL === "1" ||
        !(active ? action === "stop" || action === "renew" : action === "start")
      )
        throw new Error("连接方式已改变，请刷新状态。");
      const { retryAt, missing } = service.retryInfo();
      if (active && retryAt && !missing) cooldown = retryAt;
      if (action !== "stop" && (Date.now() < cooldown || (service.status() && !missing)))
        throw new Error("请等待配对服务就绪。");
      switching = true;
      try {
        if ((await service.close()) !== "confirmed" || closed)
          throw new Error("未确认配对服务退出。");
        active = action !== "stop";
        service = startManagedMobileService(
          active ? { ...env, MOBILE_QUICK_TUNNEL: "session", MOBILE_PAIR_PORT: "0" } : env,
          entry,
        );
      } finally {
        switching = false;
      }
    },
    close() {
      closed = true;
      return service?.close();
    },
  };
}
