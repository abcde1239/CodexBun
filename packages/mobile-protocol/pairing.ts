// A QR code is an invitation, never a durable credential. No URL navigation is required.
export const pairingKind = "codexbun-pair-v1";
// Revision 1 is the original /v1 API. Revision 2 adds range discovery
// without changing the existing QR, binding or message formats.
export const protocolHeader = "X-CodexBun-Protocol";
const minRevision = 1;
const maxRevision = 2;
export const protocolRange = `${minRevision}-${maxRevision}`;
export function compatibleRevision(range: string | null): number | null {
  const match = /^([1-9]\d{0,5})(?:-([1-9]\d{0,5}))?$/.exec(range ?? "1");
  if (!match) return null;
  const lowest = Math.max(minRevision, Number(match[1]));
  const highest = Math.min(maxRevision, Number(match[2] ?? match[1]));
  return lowest <= highest ? highest : null;
}
export const isKey = (key: unknown): key is string =>
  typeof key === "string" && /^[A-Za-z0-9_-]{43}$/.test(key);
export function httpsOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 256) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.origin === value && !u.username && !u.password
      ? u.origin
      : null;
  } catch {
    return null;
  }
}
export function readInvitation(raw: string) {
  if (raw.length > 768) return null;
  try {
    const v = JSON.parse(raw);
    const origin = httpsOrigin(v?.origin);
    return v?.kind === pairingKind && origin && isKey(v.invite)
      ? { origin, invite: v.invite as string }
      : null;
  } catch {
    return null;
  }
}
export type Binding = { origin: string; token: string };
export type MobilePairingInvite = {
  svg: string;
  expiresAt: number;
};
export const devicePermissionKeys = [
  "readProjects",
  "allowFull",
  "otherModes",
  "approveRequests",
  "createProject",
  "createThread",
] as const;
export type DevicePermission = (typeof devicePermissionKeys)[number];
export type DevicePermissions = Record<Exclude<DevicePermission, "approveRequests">, boolean> & {
  approveRequests?: boolean;
};
export type DevicePermissionChange = {
  bindingId: string;
  permission: DevicePermission;
  enabled: boolean;
};

export type MobilePairingState = {
  available: boolean;
  canConfigureOrigin?: boolean;
  instanceId?: string;
  tunnel?: {
    status: "reachable" | "unreachable" | "limited" | "unexpected" | "cloudflare530";
    checkedAt: number;
  };
  detail?: string;
  origin?: string;
  host?: string;
  awaitingPickup?: boolean;
  awaitingApproval?: boolean;
  bindingId?: string;
  permissions?: DevicePermissions;
  bound: boolean;
  enabled: boolean;
  persistent: boolean;
};
export function readBinding(raw: string | null): Binding | null {
  try {
    const v = raw && JSON.parse(raw);
    return v && httpsOrigin(v.origin) && isKey(v.token)
      ? { origin: v.origin, token: v.token }
      : null;
  } catch {
    return null;
  }
}
