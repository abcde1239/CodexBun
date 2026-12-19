import type { createMobilePairingControl } from "../../mobile/pairingControl.ts";
import type { DesktopRequests } from "./types.ts";

export function pairingRequests(
  mobilePairing: ReturnType<typeof createMobilePairingControl>,
  revokeMobileDelegations?: () => void,
) {
  return {
    getMobilePairingState: () => mobilePairing.state(),
    refreshMobilePairingState: () => mobilePairing.state(true),
    changeMobileQuickTunnel: async ({ action }) => {
      await mobilePairing.changeQuickTunnel(action);
      revokeMobileDelegations?.();
      return { changed: true as const };
    },
    changeMobileLan: async (action) => {
      await mobilePairing.changeLan(action);
      revokeMobileDelegations?.();
      return { changed: true as const };
    },
    setMobilePairingOrigin: ({ origin }) => mobilePairing.setOrigin(origin),
    createMobilePairingInvite: () => mobilePairing.invite(),
    approveMobilePairing: async ({ code, allowFull }) => {
      const result = await mobilePairing.approve(code, allowFull);
      if (result.approved) revokeMobileDelegations?.();
      return result;
    },
    setMobileDevicePermission: async (change) => {
      const result = await mobilePairing.setPermission(change);
      if (change.permission === "approveRequests" && !change.enabled) revokeMobileDelegations?.();
      return result;
    },
    setMobilePairingPersistent: ({ persistent }) => mobilePairing.setPersistent(persistent),
    revokeMobilePairing: async () => {
      const result = await mobilePairing.revoke();
      revokeMobileDelegations?.();
      return result;
    },
  } satisfies Partial<DesktopRequests>;
}
