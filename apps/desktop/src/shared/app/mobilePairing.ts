import type {
  DevicePermissionChange,
  MobilePairingInvite,
  MobilePairingState,
} from "@codexbun/mobile-protocol/pairing";

export type QuickTunnelAction = "start" | "stop" | "renew";
export type DesktopPairingState = MobilePairingState & {
  quickTunnel?: { active: boolean; retryAt?: number; missing?: boolean; switching?: boolean };
};
export type MobilePairingControl = {
  changeQuickTunnel(action: QuickTunnelAction): Promise<void>;
  state(refreshTunnel?: boolean): Promise<DesktopPairingState>;
  setOrigin(origin: string): Promise<MobilePairingState>;
  invite(): Promise<MobilePairingInvite>;
  approve(code: string, allowFull?: boolean): Promise<{ approved: boolean }>;
  setPermission(change: DevicePermissionChange): Promise<MobilePairingState>;
  setPersistent(persistent: boolean): Promise<MobilePairingState>;
  revoke(): Promise<{ revoked: true }>;
};
