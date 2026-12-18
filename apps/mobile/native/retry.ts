import {
  compatibleRevision,
  protocolRange,
  protocolHeader,
} from "@codexbun/mobile-protocol/pairing";
import { pairingMessages } from "./messages/pairing";

export const jitter = (ceiling: number) => Math.round(ceiling * (0.5 + Math.random() * 0.5));

export class RetryLater extends Error {
  constructor(
    readonly status: number,
    readonly until: number,
  ) {
    super("Service requested a cooldown");
  }
}

// Shared across foreground remounts. Never schedule or replay a write here.
const cooldowns = new Map<string, RetryLater>();
export async function fetchWithCooldown(
  url: string,
  options: RequestInit,
  onDispatch?: () => void,
) {
  const key = (options.method ?? "GET") + " " + url;
  for (const [entry, error] of cooldowns) if (error.until <= Date.now()) cooldowns.delete(entry);
  const prior = cooldowns.get(key);
  if (prior) throw prior;
  const headers = new Headers(options.headers);
  headers.set(protocolHeader, protocolRange);
  onDispatch?.();
  const response = await fetch(url, { ...options, headers });
  const range = response.headers.get(protocolHeader);
  if (compatibleRevision(range) === null || (range !== null && response.status === 426))
    throw new ProtocolMismatch();
  if (response.status === 429 || response.status === 503) {
    const raw = response.headers.get("retry-after")?.trim();
    if (raw) {
      const now = Date.now();
      const until = /^\d+$/.test(raw)
        ? now + Number(raw) * 1000
        : /^[A-Za-z]{3},/.test(raw)
          ? Date.parse(raw)
          : NaN;
      if (Number.isSafeInteger(until) && until > now) {
        const latest = Math.max(until, cooldowns.get(key)?.until ?? 0);
        const error = new RetryLater(response.status, latest);
        cooldowns.set(key, error);
        throw error;
      }
    }
  }
  return response;
}
export class ProtocolMismatch extends Error {
  constructor() {
    super(pairingMessages.protocolMismatch);
  }
}
