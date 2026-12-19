import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { isKey, pairingKind } from "@codexbun/mobile-protocol/pairing";
const secret = () => randomBytes(32).toString("base64url");
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const matches = (a: string, b: string) =>
  isKey(a) && isKey(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export interface Grants {
  get(): string | undefined;
  set(hash: string, allowFull?: boolean): void;
  clear(): void;
}
export function pairing(host: string, origin: string | null, grants: Grants, now = Date.now) {
  let revision = 0;
  const watchers = new Set<() => void>();
  const pickupSecret = randomBytes(32);
  let offer: { code: string; until: number } | undefined;
  let claim:
    | {
        ticket: string;
        short: string;
        until: number;
        approved: boolean;
        allowFull?: boolean;
        recovery?: string;
        delivered?: boolean;
      }
    | undefined;
  return {
    instanceId: randomUUID(),
    awaitingApproval() {
      return Boolean(claim && !claim.approved && claim.until > now());
    },
    getOrigin: () => origin,
    revision: () => revision,
    changeOrigin(value: string | null) {
      if (value === origin) return;
      origin = value;
      revision++;
      offer = claim = undefined;
      for (const close of watchers) close();
    },
    invite() {
      if (!origin) throw new Error("请先配置服务地址。");
      claim = undefined;
      const code = secret();
      offer = { code, until: now() + 120000 };
      return { kind: pairingKind, origin, invite: code, expiresAt: offer.until };
    },
    claim(code: string, recoverable = false) {
      if (!offer || offer.until <= now() || !matches(code, offer.code)) return;
      offer = undefined;
      claim = {
        ticket: secret(),
        short: String(randomInt(1000000)).padStart(6, "0"),
        until: now() + 120000,
        approved: false,
        ...(recoverable && { recovery: secret() }),
      };
      return {
        ticket: claim.ticket,
        short: claim.short,
        ...(claim.recovery && { recovery: claim.recovery }),
      };
    },
    approve(short: string, allowFull = false) {
      if (!claim || claim.until <= now() || short !== claim.short || claim.approved) return false;
      claim.approved = true;
      claim.allowFull = allowFull;
      return true;
    },
    awaitingPickup() {
      return Boolean(claim?.approved && !claim.delivered && claim.until > now());
    },
    poll(ticket: string, recovery?: string) {
      if (!claim || claim.until <= now() || !matches(ticket, claim.ticket)) return;
      if (claim.recovery && (!recovery || !matches(recovery, claim.recovery))) return;
      if (!claim.approved) return { status: "pending" } as const;
      const token = createHmac("sha256", pickupSecret).update(ticket).digest("base64url");
      if (claim.delivered)
        return grants.get() === digest(token)
          ? ({ status: "bound", token, host } as const)
          : undefined;
      grants.set(digest(token), claim.allowFull === true);
      if (claim.recovery) claim.delivered = true;
      else claim = undefined;
      for (const close of watchers) close();
      return { status: "bound", token, host } as const;
    },
    host(token: string) {
      return isKey(token) && digest(token) === grants.get() ? { host } : undefined;
    },
    watchHost(this: void, token: string) {
      if (!isKey(token)) return;
      const hash = digest(token);
      if (hash !== grants.get()) return;
      return {
        host,
        attach(close: () => void) {
          if (hash !== grants.get()) return;
          watchers.add(close);
          return () => watchers.delete(close);
        },
      };
    },
    cancel() {
      offer = claim = undefined;
    },
    revoke() {
      revision++;
      offer = claim = undefined;
      grants.clear();
      for (const close of watchers) close();
    },
  };
}
