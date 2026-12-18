import {
  compatibleRevision,
  isKey,
  protocolHeader,
  protocolRange,
  type DevicePermissions,
} from "@codexbun/mobile-protocol/pairing";
import type { pairing } from "../pairing/session.ts";
import {
  questionAnswerVersion,
  questionPlaceholderVersion,
  sendNotDispatched,
  sendRejectionHeader,
} from "@codexbun/mobile-protocol/chats";
import { notificationPushPath } from "@codexbun/mobile-protocol/notifications";
export function pairingApi(
  session: ReturnType<typeof pairing>,
  claimed: (short: string) => void,
  now = Date.now,
  chats?: (req: Request, bearer: string) => Promise<Response>,
  permissions?: (bearer: string) => DevicePermissions | undefined,
) {
  let windowStart = now(),
    attempts = 0;
  return async function handle(req: Request) {
    const url = new URL(req.url);
    const reply = (status: number, body: unknown = {}) =>
      Response.json(body, {
        status,
        headers: {
          "Cache-Control": "no-store",
          ...(status === 429 && {
            "Retry-After": String(Math.max(1, Math.ceil((windowStart + 60000 - now()) / 1000))),
          }),
          "Referrer-Policy": "no-referrer",
          "X-CodexBun-Instance": session.instanceId,
          [protocolHeader]: protocolRange,
        },
      });
    const historyCursor =
      req.method === "GET" &&
      /^\/v1\/threads\/[\da-f-]{36}\/timeline$/.test(url.pathname) &&
      url.searchParams.size === 1 &&
      /^\d{1,10}\.\d{1,10}\.[a-f0-9-]{36}$/.test(url.searchParams.get("before") ?? "");
    const questionVersions =
      (req.method === "GET" || req.method === "POST") &&
      /^\/v1\/threads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/questions$/.test(
        url.pathname,
      ) &&
      url.searchParams.size ===
        Number(url.searchParams.has("placeholderVersion")) +
          Number(url.searchParams.has("questionVersion")) &&
      [...url.searchParams].every(([key, value]) =>
        key === "placeholderVersion"
          ? value === questionPlaceholderVersion
          : key === "questionVersion" && value === questionAnswerVersion,
      );
    if ((url.search && !historyCursor && !questionVersions) || req.headers.has("origin"))
      return reply(403);
    if (compatibleRevision(req.headers.get(protocolHeader)) === null) return reply(426);
    if (url.pathname === "/v1/health" && req.method === "HEAD")
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store", "X-CodexBun-Instance": session.instanceId },
      });
    const auth = req.headers.get("authorization") ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (url.pathname === "/v1/claim" && req.method === "POST") {
      if (now() - windowStart >= 60000) {
        attempts = 0;
        windowStart = now();
      }
      const rejectClaim = (status: number) => reply(++attempts > 30 ? 429 : status);
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
        return rejectClaim(415);
      let code: unknown;
      let recoverable = false;
      try {
        const body = (await req.json()) as { invite?: unknown; recoverPickup?: boolean } | null;
        code = body?.invite;
        recoverable = body?.recoverPickup === true;
      } catch {
        return rejectClaim(400);
      }
      const claim = isKey(code) && session.claim(code, recoverable);
      if (!claim) return rejectClaim(403);
      claimed(claim.short);
      return reply(201, claim);
    }
    if (url.pathname === "/v1/poll" && req.method === "POST") {
      const v = session.poll(bearer, req.headers.get("x-codexbun-pickup") ?? undefined);
      return v ? reply(200, v) : reply(403);
    }
    if (url.pathname === "/v1/host" && req.method === "GET") {
      const v = session.host(bearer);
      return v
        ? reply(200, { ...v, hostStream: true, permissions: permissions?.(bearer) })
        : reply(403);
    }
    if (
      chats &&
      (url.pathname === "/v1/catalog" ||
        url.pathname === "/v1/notifications" ||
        url.pathname === notificationPushPath ||
        url.pathname === "/v1/projects" ||
        url.pathname.startsWith("/v1/projects/") ||
        url.pathname.startsWith("/v1/resources/") ||
        url.pathname.startsWith("/v1/threads/"))
    ) {
      if (!session.host(bearer)) {
        const response = reply(403);
        if (req.method === "POST" && /^\/v1\/threads\/[\da-f-]{36}\/messages$/.test(url.pathname))
          response.headers.set(sendRejectionHeader, sendNotDispatched);
        return response;
      }
      const response = await chats(req, bearer);
      response.headers.set(protocolHeader, protocolRange);
      return response;
    }
    return reply(404);
  };
}
