import { it, expect, vi } from "vite-plus/test";
import { fetchWithCooldown } from "../../src/infrastructure/relay/retry.ts";

const lanFetch = vi.hoisted(() => vi.fn());
vi.mock("../../src/platform/lan/lanClient", () => ({
  lanAvailable: () => true,
  lanFetch,
  lanSocket: vi.fn(),
}));

it("accepts an older desktop without metadata and compatible newer hosts, and reports a protocol mismatch", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ host: "legacy" }))
    .mockResolvedValueOnce(
      Response.json({ host: "newer" }, { headers: { "X-CodexBun-Protocol": "2-4" } }),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 426, headers: { "X-CodexBun-Protocol": "3-4" } }),
    );
  vi.stubGlobal("fetch", fetcher);
  try {
    const host = () =>
      fetchWithCooldown({ origin: "https://example.test" }, "/v1/host", {
        headers: { Authorization: "Bearer fixture" },
      });
    expect((await host()).ok).toBe(true);
    expect((await host()).ok).toBe(true);
    await expect(host()).rejects.toThrow("兼容版本");
    expect(fetcher.mock.calls[0]?.[1].headers.get("X-CodexBun-Protocol")).toBe("1-2");
    expect(fetcher.mock.calls[0]?.[1].headers.get("Authorization")).toBe("Bearer fixture");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([429, 503])(
  "honors %s cooldown across callers without replaying writes",
  async (status) => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 0, 1);
      vi.setSystemTime(now);
      const raw = status === 429 ? "10" : new Date(now + 10000).toUTCString();
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status, headers: { "Retry-After": raw } }))
        .mockResolvedValueOnce(Response.json({}));
      vi.stubGlobal("fetch", fetcher);
      const submit = () =>
        fetchWithCooldown({ origin: "https://example.test" }, "/op", { method: "POST" });
      await expect(submit()).rejects.toMatchObject({ status, until: now + 10000 });
      vi.advanceTimersByTime(9999);
      await expect(submit()).rejects.toMatchObject({ status });
      vi.advanceTimersByTime(1);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect((await submit()).ok).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

it("does not share cooldowns between pins or with an unpinned binding at the same origin", async () => {
  const origin = "https://10.60.70.80:8443";
  const pinA = "ef".repeat(32),
    pinB = "cd".repeat(32);
  const fallback = vi.fn().mockResolvedValue(Response.json({ host: "Public" }));
  vi.stubGlobal("fetch", fallback);
  lanFetch.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
  );
  lanFetch.mockRejectedValueOnce(new TypeError("pin mismatch"));
  try {
    const host = (lanPin?: string) =>
      fetchWithCooldown({ origin, lanPin }, "/v1/host", { redirect: "follow" });
    await expect(host(pinA)).rejects.toMatchObject({ status: 429 });
    await expect(host(pinA)).rejects.toMatchObject({ status: 429 });
    expect(lanFetch).toHaveBeenCalledOnce();
    await expect(host(pinB)).rejects.toThrow("pin mismatch");
    expect(fallback).not.toHaveBeenCalled();
    expect(lanFetch).toHaveBeenLastCalledWith(
      `${origin}/v1/host`,
      expect.objectContaining({ redirect: "error" }),
      pinB,
    );
    await expect(host()).resolves.toMatchObject({ ok: true });
    expect(fallback).toHaveBeenCalledOnce();
    await expect(host("INVALID")).rejects.toThrow("Invalid LAN relay target");
    expect(lanFetch).toHaveBeenCalledTimes(2);
    expect(fallback).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
