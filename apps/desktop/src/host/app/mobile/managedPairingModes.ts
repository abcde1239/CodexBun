import type { MobileLanAction, QuickTunnelAction } from "../../../shared/app/mobilePairing.ts";
import { isPrivateLanAddress, localPrivateLanAddresses } from "./lanAddress.ts";
import { startManagedMobileService } from "./managedService.ts";

type Mode = { kind: "fixed" } | { kind: "quick" } | { kind: "lan"; address: string };
const fixed: Mode = { kind: "fixed" };

function childEnvironment(env: NodeJS.ProcessEnv, mode: Mode) {
  const reserved =
    mode.kind === "fixed"
      ? /^MOBILE_LAN_ADDRESS$/i
      : mode.kind === "quick"
        ? /^MOBILE_(?:LAN_ADDRESS|PAIR_PORT|QUICK_TUNNEL)$/i
        : /^MOBILE_(?:LAN_ADDRESS|PAIR_PORT|QUICK_TUNNEL|PUBLIC_ORIGIN)$/i;
  const selected = Object.fromEntries(Object.entries(env).filter(([name]) => !reserved.test(name)));
  if (mode.kind === "quick")
    return { ...selected, MOBILE_QUICK_TUNNEL: "session", MOBILE_PAIR_PORT: "0" };
  if (mode.kind === "lan")
    return { ...selected, MOBILE_LAN_ADDRESS: mode.address, MOBILE_PAIR_PORT: "0" };
  return selected;
}

// The desktop owns at most one child. No replacement starts until the previous
// child's exit is confirmed, including after a failed LAN handshake.
export function managedPairingModes(
  env: NodeJS.ProcessEnv,
  entry?: string,
  { startService = startManagedMobileService, addresses = localPrivateLanAddresses } = {},
) {
  let service: ReturnType<typeof startManagedMobileService> | undefined;
  let mode: Mode = fixed;
  let switching = false;
  let awaitingClose = false;
  let closed = false;
  let revision = 0;
  let lanVerified = false;
  let fixedError: string | undefined;
  let watched: typeof service;
  let cooldown = 0;
  let cachedAddresses: { expires: number; values: string[] } | undefined;
  const envQuick = Object.entries(env).some(
    ([name, value]) =>
      /^MOBILE_QUICK_TUNNEL$/i.test(name) && (value === "1" || value === "session"),
  );

  function start(next: Mode) {
    revision++;
    lanVerified = false;
    service = startService(childEnvironment(env, next), entry);
    mode = next;
    fixedError = undefined;
    return service;
  }

  async function stopCurrent() {
    const termination = await service?.close();
    if (closed) throw new Error("未确认配对服务退出。");
    if (termination !== "confirmed") {
      awaitingClose = true;
      throw new Error("未确认配对服务退出。");
    }
    service = undefined;
  }

  function restoreFixed() {
    mode = fixed;
    try {
      start(fixed);
    } catch {
      fixedError = "无法恢复固定配对服务，请重启 CodexBun。";
    }
  }

  function finishSwitch() {
    switching = false;
    const owner = service;
    if (closed || !owner || watched === owner) return;
    // A timed-out stop can still be confirmed later. Subscribe after the
    // switch settles so even an already-resolved receipt can restore fixed.
    const exit = owner.lanExit ?? (awaitingClose ? owner.stopped : undefined);
    if (!exit) return;
    watched = owner;
    void exit.then(() => {
      if (watched === owner) watched = undefined;
      if (closed || switching || owner !== service) return;
      service = undefined;
      awaitingClose = false;
      restoreFixed();
    });
  }

  function listAddresses() {
    if (!cachedAddresses || performance.now() >= cachedAddresses.expires)
      cachedAddresses = { expires: performance.now() + 5000, values: addresses() };
    return cachedAddresses.values;
  }

  return {
    start() {
      if (!service && !closed) start(fixed);
    },
    status(this: void) {
      if (closed) return "配对服务正在关闭。";
      if (switching) return "正在切换连接方式…";
      if (mode.kind === "lan" && !lanVerified) return "尚未确认局域网服务可用，请停止局域网配对。";
      return fixedError ?? service?.status();
    },
    // Environment-managed tunnels have no switch controls, but still report startup failures.
    cloudflaredUnavailable: () => !closed && !switching && service?.retryInfo().missing === true,
    revision: () => revision,
    info() {
      if (!service || closed || envQuick || mode.kind === "lan") return;
      const retry = service.retryInfo();
      const active = mode.kind === "quick";
      return {
        active,
        switching,
        missing: active && retry.missing,
        retryAt: active ? retry.retryAt : cooldown > Date.now() ? cooldown : undefined,
      };
    },
    lanInfo() {
      if ((!service && !switching) || closed || envQuick) return;
      return {
        active: mode.kind === "lan",
        switching,
        addresses: mode.kind === "fixed" && !switching ? listAddresses() : [],
      };
    },
    lanAddress: () => (mode.kind === "lan" ? mode.address : undefined),
    async change(action: QuickTunnelAction) {
      const active = mode.kind === "quick";
      if (
        !service ||
        switching ||
        awaitingClose ||
        closed ||
        envQuick ||
        mode.kind === "lan" ||
        !(active ? action === "stop" || action === "renew" : action === "start")
      )
        throw new Error("连接方式已改变，请刷新状态。");
      const { retryAt, missing } = service.retryInfo();
      if (active && retryAt && !missing) cooldown = retryAt;
      if (action !== "stop" && (Date.now() < cooldown || (service.status() && !missing)))
        throw new Error("请等待配对服务就绪。");
      revision++;
      switching = true;
      try {
        await stopCurrent();
        start(action === "stop" ? fixed : { kind: "quick" });
      } finally {
        finishSwitch();
      }
    },
    async changeLan(action: MobileLanAction, verify: (address: string) => Promise<boolean>) {
      if (
        !service ||
        switching ||
        awaitingClose ||
        closed ||
        envQuick ||
        !action ||
        typeof action !== "object"
      )
        throw new Error("当前无法切换到局域网模式。");
      if (action.action === "stop" && mode.kind === "lan") {
        revision++;
        switching = true;
        try {
          await stopCurrent();
          restoreFixed();
          if (fixedError) throw new Error(fixedError);
        } finally {
          finishSwitch();
        }
        return;
      }
      if (
        action.action !== "start" ||
        mode.kind !== "fixed" ||
        service.status() ||
        !isPrivateLanAddress(action.address) ||
        !addresses().includes(action.address)
      )
        throw new Error("请选择仍在本机使用的私网 IPv4 地址，并确认固定配对服务已就绪。");
      const address = action.address;
      revision++;
      switching = true;
      try {
        await stopCurrent();
        try {
          // The interface may have disappeared while the prior child was draining.
          if (!addresses().includes(address)) throw new Error("该网卡地址已变更。");
          const lan = start({ kind: "lan", address });
          if (!(await lan.ready()) || closed || !(await verify(address)) || closed || lan.status())
            throw new Error("未确认局域网配对服务已就绪。");
          lanVerified = true;
        } catch (error) {
          if (!closed) {
            if (service) await stopCurrent();
            restoreFixed();
          }
          throw error;
        }
      } finally {
        finishSwitch();
      }
    },
    close() {
      closed = true;
      revision++;
      return service?.close();
    },
  };
}
