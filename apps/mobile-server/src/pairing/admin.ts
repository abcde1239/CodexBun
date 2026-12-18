import { timingSafeEqual } from "node:crypto";
import {
  devicePermissionKeys,
  httpsOrigin,
  type DevicePermissionChange,
  type DevicePermissions,
  type MobilePairingState,
} from "@codexbun/mobile-protocol/pairing";
import { probePublicOrigin } from "../connectivity/publicOrigin.ts";
import { inviteSvg } from "./qr.ts";
import type { pairing } from "./session.ts";

type Grants = {
  get(): string | undefined;
  active(): string | undefined;
  permissions(hash: string): DevicePermissions | undefined;
  updatePermission(change: DevicePermissionChange): boolean;
  persistent(): boolean;
  setPersistent(value: boolean): unknown;
};

function matches(got: string, wanted: string) {
  const a = Buffer.from(got);
  const b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function pairingAdmin(
  session: ReturnType<typeof pairing>,
  grants: Grants,
  key: string | undefined,
  host: string,
  probe: (url: string, init: RequestInit) => Promise<Response> = fetch,
  invalidate: () => void = () => {},
  persistOrigin?: (value: string) => void,
  consumeCommit?: (ticket: unknown) => boolean,
) {
  let tunnel: MobilePairingState["tunnel"];
  let checking: Promise<void> | undefined;
  let revision = session.revision();
  function syncRevision() {
    if (revision === session.revision()) return;
    revision = session.revision();
    checking = undefined;
    tunnel = undefined;
  }
  async function checkTunnel(origin: string, started: number) {
    const status = await probePublicOrigin(origin, session.instanceId, probe);
    if (session.revision() === started) tunnel = { status, checkedAt: Date.now() };
  }
  const reply = (status: number, body: unknown = {}) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const state = () => ({
    available: true,
    origin: session.getOrigin() ?? undefined,
    canConfigureOrigin: Boolean(persistOrigin),
    instanceId: session.instanceId,
    tunnel: revision === session.revision() ? tunnel : undefined,
    awaitingApproval: session.awaitingApproval(),
    host,
    awaitingPickup: session.awaitingPickup(),
    bindingId: grants.get(),
    permissions: grants.permissions(grants.get() ?? ""),
    bound: Boolean(grants.get()),
    enabled: Boolean(grants.active()),
    persistent: grants.persistent(),
  });
  return async (req: Request) => {
    if (
      new URL(req.url).search ||
      req.headers.has("origin") ||
      !key ||
      !/^[a-f\d]{64}$/i.test(key) ||
      !matches(req.headers.get("authorization") ?? "", `Bearer ${key}`)
    )
      return reply(403);
    syncRevision();
    const path = new URL(req.url).pathname;
    if (path === "/v1/admin/operation-commit" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as { ticket?: unknown } | null;
      return consumeCommit?.(body?.ticket) ? reply(200, { committed: true }) : reply(403);
    }
    if (path === "/v1/admin/origin" && req.method === "POST") {
      if (!persistOrigin) return reply(409);
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return reply(415);
      const body = (await req.json().catch(() => null)) as { origin?: unknown } | null;
      const value = httpsOrigin(body?.origin);
      if (!value) return reply(400);
      if (value !== session.getOrigin()) {
        try {
          persistOrigin(value);
        } catch {
          return reply(500);
        }
        session.changeOrigin(value);
        syncRevision();
      }
      return reply(200, state());
    }
    if (path === "/v1/admin/state" && req.method === "GET") {
      const origin = session.getOrigin();
      if (origin && req.headers.get("x-codexbun-check-tunnel") === "1") {
        const started = revision;
        checking ??= checkTunnel(origin, started).finally(() => {
          if (revision === started) checking = undefined;
        });
        await checking;
      }
      return reply(200, state());
    }
    if (path === "/v1/admin/invite" && req.method === "POST") {
      if (!session.getOrigin()) return reply(409);
      const invitation = session.invite();
      const payload = {
        kind: invitation.kind,
        origin: invitation.origin,
        invite: invitation.invite,
      };
      return reply(201, {
        expiresAt: invitation.expiresAt,
        svg: inviteSvg(JSON.stringify(payload)),
      });
    }
    if (path === "/v1/admin/approve" && req.method === "POST") {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return reply(415);
      let code: unknown,
        allowFull = false;
      try {
        const body = (await req.json()) as { code?: unknown; allowFull?: unknown };
        if (body.allowFull !== undefined && typeof body.allowFull !== "boolean") return reply(400);
        code = body.code;
        allowFull = body.allowFull === true;
      } catch {
        return reply(400);
      }
      if (typeof code !== "string" || !/^\d{6}$/.test(code)) return reply(400);
      return reply(200, { approved: session.approve(code, allowFull) });
    }
    if (path === "/v1/admin/permissions" && req.method === "POST") {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return reply(415);
      const body = (await req.json().catch(() => null)) as DevicePermissionChange | null;
      if (
        !body ||
        typeof body.bindingId !== "string" ||
        !devicePermissionKeys.includes(body.permission) ||
        typeof body.enabled !== "boolean"
      )
        return reply(400);
      if (!grants.updatePermission(body)) return reply(409);
      if (body.permission === "readProjects") invalidate();
      return reply(200, state());
    }
    if (path === "/v1/admin/settings" && req.method === "POST") {
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") return reply(415);
      let persistent: unknown;
      try {
        persistent = ((await req.json()) as { persistent?: unknown }).persistent;
      } catch {
        return reply(400);
      }
      if (typeof persistent !== "boolean") return reply(400);
      grants.setPersistent(persistent);
      return reply(200, state());
    }
    if (path === "/v1/admin/revoke" && req.method === "POST") {
      session.revoke();
      return reply(200, { revoked: true });
    }
    return reply(404);
  };
}
