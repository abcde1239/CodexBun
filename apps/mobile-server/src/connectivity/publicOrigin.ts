import type { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:https";
import {
  httpsOrigin,
  presenceSocketPath,
  websocketProbeHeader,
  type MobilePairingState,
} from "@codexbun/mobile-protocol/pairing";

import { endpointStates, type PublicEndpointProvider } from "./publicEndpoint.ts";

export function publicOriginStore(db: Database) {
  db.run(
    "CREATE TABLE IF NOT EXISTS mobile_origin (id INTEGER PRIMARY KEY CHECK (id = 1), origin TEXT NOT NULL)",
  );
  return {
    read(fallback: string | null) {
      const saved = db
        .query<{ origin: string }, []>("SELECT origin FROM mobile_origin WHERE id = 1")
        .get();
      return saved ? httpsOrigin(saved.origin) : fallback;
    },
    save(this: void, value: string) {
      db.run("INSERT OR REPLACE INTO mobile_origin (id, origin) VALUES (1, ?)", [value]);
    },
  };
}

const totalBudgetMs = 4300; // Leave headroom inside the desktop's 5-second request budget.
const stageBudgetMs = 3000;

function probeWebSocket(origin: string, instanceId: string, signal: AbortSignal): Promise<boolean> {
  const nonce = randomBytes(16).toString("base64");
  const accept = createHash("sha1") // RFC 6455 handshake challenge, not authentication.
    .update(nonce + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  return new Promise((resolve) => {
    // One HTTPS request: no redirect handling, cookie jar or reconnect.
    const req = request(origin + presenceSocketPath, {
      method: "GET",
      agent: false,
      signal,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": nonce,
        [websocketProbeHeader]: "1",
      },
    });
    req.once("error", () => resolve(false));
    req.once("response", (response) => {
      response.destroy();
      resolve(false);
    });
    req.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve(
        !signal.aborted &&
          response.statusCode === 101 &&
          response.headers.upgrade?.toLowerCase() === "websocket" &&
          response.headers.connection
            ?.toLowerCase()
            .split(/\s*,\s*/)
            .includes("upgrade") === true &&
          response.headers["sec-websocket-accept"] === accept &&
          response.headers["x-codexbun-instance"] === instanceId,
      );
    });
    req.end();
  });
}

type ProbeOptions = {
  probe?: (url: string, init: RequestInit) => Promise<Response>;
  upgrade?: typeof probeWebSocket;
  signal?: AbortSignal;
};
export async function probePublicOrigin(
  origin: string,
  instanceId: string,
  { probe = fetch, upgrade = probeWebSocket, signal }: ProbeOptions = {},
): Promise<NonNullable<MobilePairingState["tunnel"]>["status"]> {
  if (!httpsOrigin(origin)) return "unexpected";
  const total = AbortSignal.timeout(totalBudgetMs);
  const lifetime = signal ? AbortSignal.any([signal, total]) : total;
  const head = AbortSignal.any([lifetime, AbortSignal.timeout(stageBudgetMs)]);
  try {
    head.throwIfAborted();
    const response = await probe(origin + "/v1/health", {
      method: "HEAD",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: head,
    });
    head.throwIfAborted();
    if (response.status === 530 && response.headers.get("server")?.toLowerCase() === "cloudflare")
      return "cloudflare530";
    if (response.status === 429) return "limited";
    if (response.status >= 500) return "unreachable";
    if (response.status !== 204 || response.headers.get("x-codexbun-instance") !== instanceId)
      return "unexpected";
  } catch {
    return "unreachable";
  }
  const stage = AbortSignal.timeout(stageBudgetMs);
  const websocket = AbortSignal.any([lifetime, stage]);
  try {
    websocket.throwIfAborted();
    if ((await upgrade(origin, instanceId, websocket)) && !websocket.aborted) return "reachable";
  } catch {
    /* Only HTTPS was verified. Classify by the winning deadline, not the transport error. */
  }
  if (websocket.aborted && (websocket.reason === total.reason || websocket.reason === stage.reason))
    return "websocketTimeout";
  return "websocketUnavailable";
}

export function externalHttpsEndpoint(origin: string) {
  const publicOrigin = httpsOrigin(origin);
  if (!publicOrigin) throw new Error("The external endpoint must be an HTTPS origin.");
  return {
    open(_localOrigin, signal) {
      signal.throwIfAborted();
      const state = endpointStates({
        lifecycle: "open",
        publicOrigin,
        registration: "not-applicable",
        probe: "unconfirmed",
      });
      return {
        ownership: "external",
        states: state.states,
        async release() {
          state.set({ ...state.current(), lifecycle: "closed" });
        },
      };
    },
  } satisfies PublicEndpointProvider;
}
