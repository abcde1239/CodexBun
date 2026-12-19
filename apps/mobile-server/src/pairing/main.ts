import { catalogGrant } from "./catalogGrant.ts";
import { serveChats } from "../phone/socket.ts";
import { sharedChats } from "../chats/shares.ts";
import { localBridge } from "../desktop/loopback.ts";
import { operationCommits } from "../desktop/operationCommits.ts";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import qr from "qrcode-terminal";
import { httpsOrigin } from "@codexbun/mobile-protocol/pairing";
import { validAlias } from "@codexbun/mobile-protocol";
import { digest, pairing } from "./session.ts";
import { notificationPushPath } from "@codexbun/mobile-protocol/notifications";
import { expoWakeSender, notificationPush } from "../push.ts";
import { pairingApi } from "../phone/http.ts";
import { pairingAdmin } from "./admin.ts";
import { findCloudflared, cloudflaredEndpoint } from "../connectivity/cloudflared.ts";
import type { PublicEndpointLease, PublicEndpointState } from "../connectivity/publicEndpoint.ts";
import { externalHttpsEndpoint, publicOriginStore } from "../connectivity/publicOrigin.ts";
import { lanAddress, lanIdentity } from "../connectivity/lanEndpoint.ts";
if (process.argv.includes("--check-cloudflared")) {
  // Installer probe only. Do not create a profile, bind a port or start a tunnel.
  if (findCloudflared(process.env.CLOUDFLARED_PATH)) process.exit(0);
  if (process.env.CLOUDFLARED_PATH && findCloudflared(undefined)) process.exit(75);
  process.exit(74);
}
const managed = process.argv.includes("--desktop-managed");
const address = lanAddress(process.env.MOBILE_LAN_ADDRESS, managed);
const key = process.env.CODEXBUN_MOBILE_BRIDGE_KEY;
if (address && (!key || !/^[a-f\d]{64}$/i.test(key)))
  throw new Error("LAN pairing requires authenticated desktop admin.");
let origin = address ? null : httpsOrigin(process.env.MOBILE_PUBLIC_ORIGIN);
const host = process.env.MOBILE_DEVICE_ALIAS ?? "我的电脑";
if ((!managed && !origin) || !validAlias(host))
  throw new Error(
    "Set MOBILE_PUBLIC_ORIGIN to the HTTPS origin (no trailing slash), and MOBILE_DEVICE_ALIAS to a short display name.",
  );
// Temporary transports never open the fixed host's profile or reuse its grants.
const temporary = Boolean(address) || (managed && process.env.MOBILE_QUICK_TUNNEL === "session");
let dbPath = ":memory:";
if (!temporary) {
  const directory = join(process.env.LOCALAPPDATA ?? homedir(), "CodexBun", "mobile");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  dbPath = join(directory, "binding.sqlite");
}
const db = new Database(dbPath, { create: true });
if (temporary) origin = null;
const savedOrigin = managed && !temporary ? publicOriginStore(db) : undefined;
if (savedOrigin) origin = savedOrigin.read(origin);
const useQuickTunnel =
  !address && (temporary || (managed && !origin && process.env.MOBILE_QUICK_TUNNEL === "1"));
const grants = catalogGrant(db);
if (temporary) grants.setPersistent(false);
const commits = operationCommits();
const bridge = localBridge(key, undefined, commits);
const push = notificationPush(
  db,
  grants.get,
  grants.active,
  () => bridge.notifications?.(true) ?? Promise.resolve(undefined),
  !address && process.env.CODEXBUN_PUSH_PROVIDER === "expo" && key
    ? expoWakeSender(process.env.CODEXBUN_PUSH_ENDPOINT, process.env.CODEXBUN_PUSH_ACCESS_TOKEN)
    : undefined,
  Date.now,
  grants.persistent,
);
const chats = sharedChats(
  grants.active,
  bridge,
  grants.allowsFull,
  grants.permissions,
  push.baseline,
);
let http: ReturnType<typeof pairingApi>;
let published: string | null = null;
// Own the listener before publishing it; a port conflict cannot expose a different application.
const lan = address ? { address, ...(await lanIdentity(address)) } : undefined;
const phonePort = lan ? 0 : Number(process.env.MOBILE_PAIR_PORT ?? (useQuickTunnel ? 0 : 8790));
const server = serveChats(
  phonePort,
  () => published,
  chats,
  (req) => http(req),
  (token) => session.watchHost(token),
  lan ? undefined : () => session.instanceId,
  lan && { hostname: lan.address, tls: lan.tls },
);
if (lan) origin = `https://${lan.address}:${server.port}`;
const lifetime = new AbortController();
let lease: PublicEndpointLease | undefined;
let stopping: Promise<never> | undefined;
function stop(code: number): Promise<never> {
  return (stopping ??= shutdown(code));
}
async function shutdown(code: number): Promise<never> {
  lifetime.abort();
  published = null;
  await lease?.release();
  process.exit(code);
}
if (managed) {
  process.stdin.on("end", () => void stop(0));
  process.stdin.resume();
}
// A new LAN identity requires a fresh explicit start by the desktop owner.
if (lan) setTimeout(() => void stop(76), lan.expiresAt - Date.now()).unref();
function openExternal(value: string) {
  return externalHttpsEndpoint(value).open(server.url.origin, lifetime.signal);
}
function exitCode(state: PublicEndpointState) {
  return state.failure === "unavailable" ? 74 : state.failure === "rate-limited" ? 73 : 72;
}
if (!lan) {
  lease = useQuickTunnel
    ? cloudflaredEndpoint().open(server.url.origin, lifetime.signal)
    : origin
      ? openExternal(origin)
      : undefined;
}
const updates = lease?.states()[Symbol.asyncIterator]();
if (updates) {
  let allocated = false;
  while (true) {
    const result = await updates.next();
    if (result.done || lifetime.signal.aborted) await stop(72);
    const state: PublicEndpointState = result.value;
    if (state.lifecycle !== "open") await stop(exitCode(state));
    if (!allocated && useQuickTunnel && state.publicOrigin) {
      allocated = true;
      console.info("CODEXBUN_TUNNEL_ALLOCATED");
    }
    if (
      state.publicOrigin &&
      (state.registration === "registered" || state.registration === "not-applicable")
    ) {
      origin = state.publicOrigin;
      break;
    }
  }
}
grants.selectOrigin(origin);
const session = pairing(host, origin, {
  get: grants.get,
  set(hash, allowFull) {
    grants.set(hash, allowFull);
    commits.clear();
    push.invalidate(true);
    chats.clear();
  },
  clear() {
    grants.clear();
    commits.clear();
    push.invalidate(true);
    chats.clear();
  },
});
const admin = key
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: Number(process.env.MOBILE_PAIR_ADMIN_PORT ?? 8792),
      maxRequestBodySize: 1024,
      fetch: pairingAdmin(
        session,
        {
          ...grants,
          updatePermission(change) {
            if (!grants.updatePermission(change)) return false;
            commits.clear();
            return true;
          },
          setPersistent(value) {
            grants.setPersistent(!temporary && value);
            push.persist();
          },
        },
        key,
        host,
        {
          localOrigin: lan ? undefined : server.url.origin,
          lanPin: lan?.pin,
          invalidate: () => {
            push.invalidate();
            chats.clear();
          },
          persistOrigin:
            savedOrigin && !useQuickTunnel
              ? (value) => {
                  const next = openExternal(value);
                  try {
                    grants.selectOrigin(value, savedOrigin.save);
                  } catch (error) {
                    void next.release();
                    throw error;
                  }
                  void lease?.release();
                  lease = next;
                  published = value;
                  commits.clear();
                  chats.clear();
                  push.invalidate(true);
                }
              : undefined,
          consumeCommit: commits.consume,
        },
      ),
    })
  : undefined;
http = pairingApi(
  session,
  (short) => {
    if (!managed)
      console.info(
        `安卓请求绑定并浏览全部已登记项目及未归档会话（含以后新增的项目和会话）。请核对手机上的 ${short}，一致才输入: approve ${short}`,
      );
  },
  Date.now,
  (req, bearer) =>
    new URL(req.url).pathname === notificationPushPath
      ? push.http(req, digest(bearer))
      : chats.http(req, bearer),
  (bearer) => grants.permissions(digest(bearer)),
);
published = origin;
async function monitorTunnel(states: AsyncIterator<PublicEndpointState>) {
  while (!lifetime.signal.aborted) {
    const result = await states.next();
    if (lifetime.signal.aborted) return;
    if (result.done) return stop(72);
    const state = result.value;
    if (state.lifecycle !== "open") return stop(exitCode(state));
    if (state.publicOrigin !== origin) return stop(72);
    const next = state.registration === "registered" ? origin : null;
    if (published === next) continue;
    published = next;
    session.changeOrigin(next);
    if (!next) {
      commits.clear();
      chats.clear();
      push.invalidate();
    } else console.info("CODEXBUN_MOBILE_READY");
  }
}
if (useQuickTunnel && updates) void monitorTunnel(updates);
const pushTimer = !lan ? setInterval(() => published && void push.tick(), 2000) : undefined;
pushTimer?.unref();
if (managed) {
  console.info("CODEXBUN_MOBILE_READY");
} else {
  const show = () => {
    const invitation = session.invite();
    qr.generate(JSON.stringify(invitation), { small: true }, (code) =>
      console.info(`用 CodexBun 内的相机扫码（两分钟内有效）：\n${code}`),
    );
  };
  console.info(
    `配对服务 ${server.url.origin}，主机 ${host}。确认绑定即共享全部登记项目和未归档会话。unshare 暂停；share-all 恢复。输入 pair 生成二维码；cancel 拒绝；revoke 撤销已绑定手机；quit 退出。`,
  );
  const cli = createInterface({ input: process.stdin, output: process.stdout });
  cli.on("line", (line) => {
    const s = line.trim();
    if (s === "share-all") {
      if (grants.get()) {
        grants.enable(true);
        console.info("已恢复现有绑定的项目访问。");
      } else console.info("请先在新版重新配对。");
    } else if (s === "unshare") {
      grants.enable(false);
      commits.clear();
      push.invalidate();
      chats.clear();
      console.info("已停止全部会话分享。");
    } else if (s === "pair") show();
    else if (s === "cancel") {
      session.cancel();
      console.info("已取消邀请。");
    } else if (s === "revoke") {
      session.revoke();
      console.info("已撤销授权。");
    } else if (s === "quit") cli.close();
    else if (/^approve \d{6}$/.test(s))
      console.info(
        session.approve(s.slice(8)) ? "已确认，等待手机领取。" : "请求不存在、已确认或已过期。",
      );
  });
  cli.on("close", () => {
    clearInterval(pushTimer);
    push.invalidate();
    session.cancel();
    void admin?.stop(true);
    void lease?.release();
    void server.stop(true);
    db.close();
  });
}
