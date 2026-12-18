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

export function mobileServiceEnvironment(bridgeKey: string): NodeJS.ProcessEnv {
  const serviceKeys =
    /^(?:MOBILE_(?:PUBLIC_ORIGIN|DEVICE_ALIAS|QUICK_TUNNEL|PAIR_PORT|PAIR_ADMIN_PORT)|CLOUDFLARED_PATH|CODEXBUN_PUSH_(?:PROVIDER|ENDPOINT|ACCESS_TOKEN))$/i;
  const base = engineEnvironment(false);
  for (const name of Object.keys(base)) {
    if (/^(?:OPENAI_|CODEX_|SSH_AUTH_SOCK$)/i.test(name)) delete base[name];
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
  let status: string | undefined;
  let closing: Promise<ProcessTermination> | undefined;
  let active: ReturnType<typeof launch> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryAt: number | undefined;
  let missing = false;
  let limitedRetries = 0;
  function launch() {
    retryAt = undefined;
    missing = false;
    status =
      env.MOBILE_QUICK_TUNNEL !== "session" &&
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
      if (line === "CODEXBUN_TUNNEL_ALLOCATED") {
        limitedRetries = 0;
        status =
          "已取得临时地址，正在连接 Cloudflare 边缘节点。若持续等待，请检查出站 TCP/UDP 7844。";
      }
      if (line === "CODEXBUN_MOBILE_READY") {
        limitedRetries = 0;
        status = undefined;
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
      if (closing) return;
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
  active = launch();
  return {
    status: () => status,
    retryInfo: () => ({ retryAt, missing }),
    close() {
      if (closing) return closing;
      clearTimeout(retry);
      const running = active;
      closing = Promise.resolve().then(async () => {
        if (!running) return "confirmed";
        const { child, lifecycle, lines } = running;
        try {
          child.stdin.end();
        } catch {
          // The stop watcher still handles an already closed or failed pipe.
        }
        const termination = await lifecycle.stop({ graceMs: serviceCloseGraceMs });
        if (termination === "unconfirmed") {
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
