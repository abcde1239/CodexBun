import type { RelayTarget } from "../../infrastructure/relay/relayBinding";
import { fetchWithCooldown } from "../../infrastructure/relay/retry";

export class Denied extends Error {
  constructor(readonly instance?: string) {
    super("Pairing request refused");
  }
}

async function api(
  target: RelayTarget,
  path: string,
  method: string,
  token?: string,
  invite?: string,
  recovery?: string,
) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetchWithCooldown(target, path, {
      method,
      redirect: "error",
      signal: ctrl.signal,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(invite ? { "Content-Type": "application/json" } : {}),
        ...(recovery ? { "X-CodexBun-Pickup": recovery } : {}),
      },
      ...(invite ? { body: JSON.stringify({ invite, recoverPickup: true }) } : {}),
    });
    if (res.status === 403) {
      // Only forget credentials on a pairing-service refusal. A tunnel can return its own 403.
      const instance = res.headers.get("x-codexbun-instance");
      if (instance && res.headers.get("content-type")?.startsWith("application/json"))
        throw new Denied(instance);
      if (
        path !== "/v1/host" &&
        !recovery &&
        res.headers.get("content-type")?.startsWith("application/json") &&
        JSON.stringify(await res.json()) === "{}"
      )
        throw new Denied(); // Legacy invitation refusal. Only a marked host refusal may erase a binding.
      throw new Error();
    }
    if (!res.ok) throw new Error();
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

export function claimPairing(target: RelayTarget, invite: string) {
  return api(target, "/v1/claim", "POST", undefined, invite);
}

export function pollPairing(target: RelayTarget, ticket: string, recovery?: string) {
  return api(target, "/v1/poll", "POST", ticket, undefined, recovery);
}

export function readPairingHost(target: RelayTarget, token: string) {
  return api(target, "/v1/host", "GET", token);
}
