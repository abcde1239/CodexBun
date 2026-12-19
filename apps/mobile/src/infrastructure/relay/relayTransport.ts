import { isLanOrigin, isLanPin } from "@codexbun/mobile-protocol/pairing";
import { lanAvailable, lanFetch, lanSocket } from "../../platform/lan/lanClient";
import type { RelayTarget } from "./relayBinding";

export class LanUpgradeRequired extends Error {}

export function lanPinFor(target: RelayTarget): string | undefined {
  if (target.lanPin === undefined) return;
  if (!isLanOrigin(target.origin) || !isLanPin(target.lanPin)) {
    throw new Error("Invalid LAN relay target");
  }
  if (!lanAvailable()) throw new LanUpgradeRequired();
  return target.lanPin;
}

export { lanFetch, lanSocket };
