import { httpsOrigin, isKey, isLanOrigin, isLanPin } from "@codexbun/mobile-protocol/pairing";
import type { RelayTarget } from "../../infrastructure/relay/relayBinding";

export const pairingLifetime = 120000;

export type PendingPairing = RelayTarget & {
  kind: "pending";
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
    const pin = value?.lanPin;
    const origin =
      pin === undefined
        ? httpsOrigin(value?.origin)
        : isLanOrigin(value.origin) && isLanPin(pin)
          ? value.origin
          : null;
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
      ...(pin !== undefined && { lanPin: pin }),
      ticket: value.ticket,
      recovery: value.recovery,
      short: value.short,
      until: value.until,
    };
  } catch {
    return null;
  }
}
