import { isLanOrigin } from "@codexbun/mobile-protocol/pairing";
import { networkInterfaces } from "node:os";

export function isPrivateLanAddress(address: unknown): address is string {
  return typeof address === "string" && address.length <= 15 && isLanOrigin(`https://${address}:1`);
}

export function privateLanOriginAddress(origin: unknown) {
  return isLanOrigin(origin) ? new URL(origin).hostname : undefined;
}

export function localPrivateLanAddresses(readInterfaces = networkInterfaces) {
  try {
    const addresses = new Set<string>();
    for (const entries of Object.values(readInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === "IPv4" && !entry.internal && isPrivateLanAddress(entry.address))
          addresses.add(entry.address);
      }
    }
    return [...addresses].sort().slice(0, 32);
  } catch {
    return [];
  }
}
