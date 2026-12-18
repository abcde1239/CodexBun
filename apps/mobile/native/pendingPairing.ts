import { httpsOrigin, isKey } from "@codexbun/mobile-protocol/pairing";

export const pairingLifetime = 120000;

export type PendingPairing = {
  kind: "pending";
  origin: string;
  ticket: string;
  recovery?: string;
  short: string;
  until: number;
};

// The binding slot contains either the pending proof or the verified binding. Other
// readers use readBinding, so they cannot treat a pending proof as authorization.
export function readPendingPairing(raw: string | null): PendingPairing | null {
  try {
    const value = raw && JSON.parse(raw);
    const origin = httpsOrigin(value?.origin);
    if (
      !origin ||
      value.kind !== "pending" ||
      !isKey(value.ticket) ||
      !isKey(value.recovery) ||
      typeof value.short !== "string" ||
      !/^\d{6}$/.test(value.short) ||
      !Number.isSafeInteger(value.until) ||
      value.until > Date.now() + pairingLifetime
    )
      return null;
    return {
      kind: "pending",
      origin,
      ticket: value.ticket,
      recovery: value.recovery,
      short: value.short,
      until: value.until,
    };
  } catch {
    return null;
  }
}
