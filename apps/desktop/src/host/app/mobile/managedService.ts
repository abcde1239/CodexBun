import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { engineEnvironment } from "../../codex/runtime/engineEnvironment.ts";
import {
  releaseProcessIo,
  watchProcessClose,
  type ProcessTermination,
} from "../../platform/process/processStop.ts";

const serviceCloseGraceMs = 1500;
const lanStartupMs = 8000;

export function mobileServiceEnvironment(bridgeKey: string): NodeJS.ProcessEnv {
  const serviceKeys =
    /^(?:MOBILE_(?:PUBLIC_ORIGIN|DEVICE_ALIAS|QUICK_TUNNEL|PAIR_PORT|PAIR_ADMIN_PORT)|CLOUDFLARED_PATH|CODEXBUN_PUSH_(?:PROVIDER|ENDPOINT|ACCESS_TOKEN))$/i;
  const base = engineEnvironment(false);
  for (const name of Object.keys(base)) {
    if (/^(?:OPENAI_|CODEX_|SSH_AUTH_SOCK$|MOBILE_LAN_ADDRESS$)/i.test(name)) delete base[name];
  }
  return {
    ...base,
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => serviceKeys.test(name))),
    CODEXBUN_MOBILE_BRIDGE_KEY: bridgeKey,
  };
}

export function startManagedMobileService(
  env: NodeJS.ProcessEnv,
  entry = fileURLToPath(new URL("../mobile-server/pair.js", import.meta.url)),
) {
  const lan = !!env.MOBILE_LAN_ADDRESS;
  let started: ((ready: boolean) => void) | undefined;
  let startup: ReturnType<typeof setTimeout> | undefined;
  const ready = lan
    ? new Promise<boolean>((resolve) => {
        started = resolve;
        startup = setTimeout(() => resolve(false), lanStartupMs);
      })
    : undefined;
  function settleStartup(value: boolean) {
    clearTimeout(startup);
    started?.(value);
    started = undefined;
  }
  let status: string | undefined;
  let closing: Promise<ProcessTermination> | undefined;
  // A bounded close attempt may time out before the child actually closes.
  const stopped = Promise.withResolvers<void>();
  let active: ReturnType<typeof launch> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryAt: number | undefined;
  let missing = false;
  let limitedRetries = 0;
  function launch() {
    retryAt = undefined;
    missing = false;
    status = lan
      ? "正在启动临时局域网配对服务…"
      : env.MOBILE_QUICK_TUNNEL !== "session" &&
          (env.MOBILE_PUBLIC_ORIGIN || env.MOBILE_QUICK_TUNNEL !== "1")
        ? "正在启动本机配对服务…"
        : limitedRetries
          ? "正在重试申请 Cloudflare 临时地址（上次申请返回 429）…"
          : "正在向 Cloudflare 申请临时地址…";
    const child = spawn(process.execPath, [entry, "--desktop-managed"], {
      env,
      cwd: dirname(entry),
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lifecycle = watchProcessClose(child);
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (closing) return;
      if (!lan && line === "CODEXBUN_TUNNEL_ALLOCATED") {
        limitedRetries = 0;
        status =
          "已取得临时地址，正在连接 Cloudflare 边缘节点。若持续等待，请检查出站 TCP/UDP 7844。";
      }
      if (line === "CODEXBUN_MOBILE_READY") {
        limitedRetries = 0;
        status = undefined;
        settleStartup(true);
      }
    });
    child.on("error", () => {
      /* close also fires on spawn failure */
    });
    child.stdin.on("error", () => {
      /* already exited */
    });
    void lifecycle.closed.then((code) => {
      lines.close();
      if (active?.child === child) active = undefined;
      if (closing) {
        stopped.resolve();
        return;
      }
      if (lan) {
        status = "临时局域网配对服务已停止。可退出局域网模式并恢复固定连接。";
        settleStartup(false);
        return;
      }
      let delayMinutes = 1;
      switch (code) {
        case 72:
          status = "Cloudflare 隧道未连接。请检查网络，一分钟后自动重试。";
          break;
        case 73:
          limitedRetries++;
          delayMinutes = Math.min(30, 2 ** limitedRetries);
          status = `Cloudflare 临时地址申请被限流（HTTP 429），${delayMinutes} 分钟后自动重试。`;
          break;
        case 74:
          missing = true;
          status = "无法启动 cloudflared。请检查安装路径，一分钟后自动重试。";
          break;
        default:
          status = "配对服务未启动。请检查本机配对端口和服务配置，一分钟后自动重试。";
      }
      retryAt = Date.now() + delayMinutes * 60000;
      retry = setTimeout(() => {
        retry = undefined;
        if (!closing) active = launch();
      }, delayMinutes * 60000);
    });
    return { child, lifecycle, lines };
  }
  try {
    active = launch();
  } catch (error) {
    settleStartup(false);
    throw error;
  }
  const lanExit = lan ? active.lifecycle.closed : undefined;
  return {
    status: () => status,
    ready: () => ready ?? Promise.resolve(false),
    lanExit,
    stopped: stopped.promise,
    retryInfo: () => ({ retryAt, missing }),
    close() {
      if (closing) return active ? closing : Promise.resolve<ProcessTermination>("confirmed");
      clearTimeout(retry);
      settleStartup(false);
      const running = active;
      closing = Promise.resolve().then(async () => {
        if (!running) {
          stopped.resolve();
          return "confirmed";
        }
        const { child, lifecycle, lines } = running;
        try {
          child.stdin.end();
        } catch {
          // The stop watcher still handles an already closed or failed pipe.
        }
        const termination = await lifecycle.stop({ graceMs: serviceCloseGraceMs });
        if (termination === "unconfirmed" && active === running) {
          status = "未确认本机配对服务已退出。";
          lines.close();
          releaseProcessIo(child);
        }
        return termination;
      });
      return closing;
    },
  };
}
