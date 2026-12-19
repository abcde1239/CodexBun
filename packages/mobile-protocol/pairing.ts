// A QR code is an invitation, never a durable credential. No URL navigation is required.
export const pairingKind = "codexbun-pair-v1";
export const lanPairingKind = "codexbun-lan-v1";
// Revision 1 is the original /v1 API. Revision 2 adds range discovery
// without changing the existing QR, binding or message formats.
// Anonymous handshake-only probe of the host presence endpoint.
export const presenceSocketPath = "/v1/host/live";
export const websocketProbeHeader = "X-CodexBun-WebSocket-Probe";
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
export function isLanPin(value: unknown): value is string {
  return typeof value === "string" && value.length === 64 && /^[a-f0-9]+$/.test(value);
}
export function isLanOrigin(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 29) return false;
  const match = /^https:\/\/((?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}):([1-9]\d{0,4})$/.exec(
    value,
  );
  if (!match || match[0] !== value || Number(match[2]) > 65535) return false;
  const [a, b, c, d] = match[1].split(".").map(Number);
  return (
    Math.max(a, b, c, d) <= 255 &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
  );
}
export function readInvitation(
  raw: string,
): { origin: string; invite: string; lanPin?: string } | null {
  if (raw.length > 768) return null;
  try {
    const v = JSON.parse(raw);
    if (!isKey(v?.invite)) return null;
    const { origin, invite, lanPin } = v;
    if (v.kind === lanPairingKind)
      return isLanOrigin(origin) && isLanPin(lanPin) ? { origin, invite, lanPin } : null;
    return v.kind === pairingKind && lanPin === undefined && httpsOrigin(origin)
      ? { origin, invite }
      : null;
  } catch {
    return null;
  }
}
export type Binding = { origin: string; token: string; lanPin?: string };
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
  lan?: boolean;
  canConfigureOrigin?: boolean;
  instanceId?: string;
  tunnel?: {
    status:
      | "reachable"
      | "unreachable"
      | "limited"
      | "unexpected"
      | "cloudflare530"
      | "websocketUnavailable"
      | "websocketTimeout";
    checkedAt: number;
  };
  detail?: string;
  origin?: string;
  /** Actual phone listener, exposed only by authenticated local admin. */
  localOrigin?: string;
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
    if (!isKey(v?.token)) return null;
    const { origin, token, lanPin } = v;
    if (lanPin !== undefined)
      return isLanOrigin(origin) && isLanPin(lanPin) ? { origin, token, lanPin } : null;
    return httpsOrigin(origin) ? { origin, token } : null;
  } catch {
    return null;
  }
}
