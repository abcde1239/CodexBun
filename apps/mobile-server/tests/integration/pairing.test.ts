import { describe, it, expect, vi } from "vite-plus/test";
import { pairing, type Grants } from "../../src/pairing/session.ts";
import { pairingApi } from "../../src/phone/http.ts";
import {
  isLanOrigin,
  isLanPin,
  lanPairingKind,
  pairingKind,
  readBinding,
  readInvitation,
} from "@codexbun/mobile-protocol/pairing";
const origin = "https://example.test";
function setup() {
  let hash: string | undefined;
  let now = 0;
  const store: Grants = {
    get: () => hash,
    set: (v) => {
      hash = v;
    },
    clear: () => {
      hash = undefined;
    },
  };
  const s = pairing("PC", origin, store, () => now);
  const codes: string[] = [];
  const api = pairingApi(
    s,
    (c) => codes.push(c),
    () => now,
  );
  const request = (p: string, method = "GET", token = "", body?: unknown) =>
    api(
      new Request(origin + p, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  return {
    s,
    api,
    store,
    codes,
    request,
    advance: () => {
      now += 120001;
    },
  };
}
describe("Android invitation", () => {
  it("accepts pinned LAN QR and bindings only at canonical RFC1918 HTTPS origins", () => {
    const pin = "a".repeat(64);
    const secret = "b".repeat(43);
    const lan = "https://192.168.1.8:19000";
    const scan = (origin: string, lanPin: unknown = pin, kind = lanPairingKind) =>
      readInvitation(JSON.stringify({ kind, origin, invite: secret, lanPin }));
    const binding = (origin: string, lanPin?: unknown) =>
      readBinding(JSON.stringify({ origin, token: secret, lanPin }));
    expect(scan(lan)).toEqual({ origin: lan, invite: secret, lanPin: pin });
    expect(binding(lan, pin)).toEqual({ origin: lan, token: secret, lanPin: pin });
    // Legacy HTTPS with a normally trusted private reverse proxy remains compatible.
    expect(binding(lan)).toEqual({ origin: lan, token: secret });
    expect(scan(origin, pin, pairingKind)).toBeNull();
    expect(scan(lan, null)).toBeNull();
    expect(
      readInvitation(JSON.stringify({ kind: lanPairingKind, origin: lan, invite: secret })),
    ).toBeNull();
    for (const unsafePin of ["A".repeat(64), "0".repeat(63) + "\n", null, 42]) {
      expect(isLanPin(unsafePin)).toBe(false);
      expect(binding(lan, unsafePin)).toBeNull();
    }
    for (const host of ["10.0.0.1:443", "172.16.0.1:1", "172.31.255.254:65535"])
      expect(isLanOrigin(`https://${host}`)).toBe(true);
    for (const o of [
      origin,
      "https://192.168.1.8",
      "https://192.168.001.8:19000",
      "https://192.168.1.8:65536",
      "https://192.168.1.8:0",
      "https://192.168.1.8:19000/",
      "https://192.168.1.8:19000\n",
      "https://a@192.168.1.8:19000",
      "https://127.0.0.1:19000",
      "https://100.64.0.1:19000",
      "https://172.32.0.1:19000",
      "https://[::1]:19000",
    ]) {
      expect(isLanOrigin(o)).toBe(false);
      expect(scan(o)).toBeNull();
      expect(binding(o, pin)).toBeNull();
    }
  });
  it("intersects protocol ranges before consuming an invitation and accepts legacy clients", async () => {
    for (const range of [undefined, "1", "2-4"]) {
      const { s, api } = setup();
      const { invite } = s.invite();
      const claim = (versions?: string) =>
        api(
          new Request(origin + "/v1/claim", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(versions && { "X-CodexBun-Protocol": versions }),
            },
            body: JSON.stringify({ invite }),
          }),
        );
      for (const invalid of ["3-4", "2-1", "abc"]) expect((await claim(invalid)).status).toBe(426);
      const result = await claim(range);
      expect(result.status).toBe(201);
      expect(result.headers.get("X-CodexBun-Protocol")).toBe("1-2");
    }
  });
  it("requires local approval, consumes once and persists only the revocable grant hash", async () => {
    const { s, request, codes, store } = setup();
    const { invite } = s.invite();
    const send = () => request("/v1/claim", "POST", "", { invite });
    const res = await send();
    expect(res.status).toBe(201);
    const { short, ticket } = (await res.json()) as { short: string; ticket: string };
    expect(codes).toEqual([short]);
    expect((await send()).status).toBe(403);
    expect((await request("/v1/host", "GET", ticket)).status).toBe(403);
    expect(await (await request("/v1/poll", "POST", ticket)).json()).toEqual({ status: "pending" });
    expect(s.approve("wrong")).toBe(false);
    expect((await request("/approve", "POST")).status).toBe(404);
    expect((await request("/host")).status).toBe(404);
    expect(s.approve(short)).toBe(true);
    const { token } = (await (await request("/v1/poll", "POST", ticket)).json()) as {
      token: string;
    };
    expect(store.get()).not.toBe(token);
    expect(s.poll(ticket)).toBeUndefined();
    expect(await (await request("/v1/host", "GET", token)).json()).toEqual({
      host: "PC",
      hostStream: true,
    });
    const restart = pairing("PC", origin, store);
    expect(restart.host(token)).toEqual({ host: "PC" });
    restart.revoke();
    expect((await request("/v1/host", "GET", token)).status).toBe(403);
  });
  it("expires offers and pending approvals, and invalidates replaced or canceled requests", () => {
    const { s, advance } = setup();
    const first = s.invite();
    advance();
    expect(s.claim(first.invite)).toBeUndefined();
    const a = s.claim(s.invite().invite)!;
    advance();
    expect(s.approve(a.short)).toBe(false);
    expect(s.poll(a.ticket)).toBeUndefined();
    const b = s.claim(s.invite().invite)!;
    s.invite();
    expect(s.poll(b.ticket)).toBeUndefined();
    const c = s.claim(s.invite().invite)!;
    s.cancel();
    expect(s.approve(c.short)).toBe(false);
  });
  it("forwards only a validated history cursor for an authorized binding", async () => {
    const { s } = setup();
    const claim = s.claim(s.invite().invite)!;
    expect(s.approve(claim.short)).toBe(true);
    const grant = s.poll(claim.ticket);
    if (grant?.status !== "bound") throw Error("Missing grant");
    const chats = vi.fn(async () => Response.json({ lines: [] }));
    const api = pairingApi(s, () => {}, Date.now, chats);
    const path = "/v1/threads/" + crypto.randomUUID() + "/timeline";
    const cursor = "12.34." + crypto.randomUUID();
    const read = (query: string, token = grant.token) =>
      api(new Request(origin + path + query, { headers: { authorization: "Bearer " + token } }));
    expect((await read("?before=" + cursor)).status).toBe(200);
    expect((await read("?before=" + cursor, "revoked")).status).toBe(403);
    expect((await read("?before=invalid")).status).toBe(403);
    expect((await read("?before=" + cursor + "&extra=x")).status).toBe(403);
    expect(chats).toHaveBeenCalledOnce();
  });
  it("recovers a lost pickup response without granting twice or reviving a revoked ticket", async () => {
    const { s, request, api, store, advance } = setup();
    const writes = vi.spyOn(store, "set");
    async function claim() {
      const res = await request("/v1/claim", "POST", "", {
        invite: s.invite().invite,
        recoverPickup: true,
      });
      return (await res.json()) as { short: string; ticket: string; recovery: string };
    }
    const first = await claim();
    const poll = (proof: string) =>
      api(
        new Request(origin + "/v1/poll", {
          method: "POST",
          headers: {
            authorization: "Bearer " + first.ticket,
            "X-CodexBun-Pickup": proof,
          },
        }),
      );
    expect(await (await poll(first.recovery)).json()).toEqual({ status: "pending" });
    expect(s.approve(first.short)).toBe(true);
    expect((await poll("wrong")).status).toBe(403);
    expect((await request("/v1/poll", "POST", first.ticket)).status).toBe(403);
    const delivered = (await (await poll(first.recovery)).json()) as {
      status: string;
      token: string;
    };
    expect(delivered.status).toBe("bound");
    expect(s.awaitingPickup()).toBe(false);
    expect(await (await poll(first.recovery)).json()).toEqual(delivered);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(s.host(delivered.token)).toEqual({ host: "PC" });
    advance();
    expect((await poll(first.recovery)).status).toBe(403);
    const second = await claim();
    expect(s.approve(second.short)).toBe(true);
    expect(s.poll(second.ticket, second.recovery)?.status).toBe("bound");
    s.revoke();
    expect(s.poll(second.ticket, second.recovery)).toBeUndefined();
  });
  it("bounds claim attempts and rejects unsafe QR and stored origins", async () => {
    const { request, s, advance } = setup();
    for (let i = 0; i < 30; i++)
      expect((await request("/v1/claim", "POST", "", { invite: "invalid" })).status).toBe(403);
    const v = s.invite();
    const limited = await request("/v1/claim", "POST", "", { invite: "invalid" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect((await request("/v1/claim", "POST", "", v)).status).toBe(201);
    expect((await request("/v1/claim", "POST", "", v)).status).toBe(429);
    advance();
    expect((await request("/v1/claim", "POST", "", s.invite())).status).toBe(201);
    expect(readInvitation(JSON.stringify(v))).toEqual({ origin, invite: v.invite });
    for (const o of [
      "http://host",
      "https://user@host",
      "https://host/path",
      "https://host?token=secret",
    ]) {
      expect(readInvitation(JSON.stringify({ ...v, origin: o }))).toBeNull();
      expect(readBinding(JSON.stringify({ origin: o, token: v.invite }))).toBeNull();
    }
    expect(readInvitation("exp://dev:8081")).toBeNull();
  });
});
