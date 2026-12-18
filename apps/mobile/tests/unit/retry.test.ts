import { it, expect, vi } from "vite-plus/test";
import { fetchWithCooldown } from "../../native/retry.ts";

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
      fetchWithCooldown("https://example.test/v1/host", {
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
      const submit = () => fetchWithCooldown("https://example.test/op", { method: "POST" });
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
