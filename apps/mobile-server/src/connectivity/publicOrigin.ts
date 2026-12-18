import type { Database } from "bun:sqlite";
import { httpsOrigin, type MobilePairingState } from "@codexbun/mobile-protocol/pairing";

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

export async function probePublicOrigin(
  origin: string,
  instanceId: string,
  probe: (url: string, init: RequestInit) => Promise<Response>,
): Promise<NonNullable<MobilePairingState["tunnel"]>["status"]> {
  try {
    const response = await probe(origin + "/v1/health", {
      method: "HEAD",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (response.status === 530 && response.headers.get("server")?.toLowerCase() === "cloudflare")
      return "cloudflare530";
    if (response.status === 429) return "limited";
    if (response.status < 500)
      return response.status === 204 && response.headers.get("x-codexbun-instance") === instanceId
        ? "reachable"
        : "unexpected";
  } catch {
    /* DNS, TLS, and request timeouts all leave reachability unconfirmed. */
  }
  return "unreachable";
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
