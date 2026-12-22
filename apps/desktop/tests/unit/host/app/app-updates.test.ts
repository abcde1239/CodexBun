import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createAppUpdates } from "@host/app/updates/appUpdates";
import {
  fetchEnvelope,
  stageInstaller,
  verifiedInstaller,
} from "@host/platform/windows/updates/download";
import {
  newer,
  verifyRelease,
  validateRelease,
  type Release,
} from "../../../../../../packages/update-protocol/index.ts";
import { readSignedRelease } from "../../../../../../packages/update-protocol/node.ts";

const signing = await vi.hoisted(async () =>
  (await import("node:crypto")).generateKeyPairSync("ed25519"),
);
vi.mock("../../../../../../packages/update-protocol/key.ts", () => ({
  signingPublicKey: signing.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
}));
function signedEnvelope() {
  const payload = JSON.stringify(release);
  const signature = sign(null, Buffer.from(payload), signing.privateKey).toString("base64");
  return JSON.stringify({ payload, signature, keyId: "codexbun-1" });
}

const bytes = "installer";
const asset = {
  version: "0.10.0",
  tag: "v1.2.3",
  sha256: createHash("sha256").update(bytes).digest("hex"),
  bytes: bytes.length,
};
const release: Release = {
  product: "CodexBun",
  schemaVersion: 1,
  channel: "stable",
  windows: { ...asset, arch: "x64" },
  android: { ...asset, package: "dev.codexbun.companion", versionCode: 21 },
};
const dirs: string[] = [];
function directory() {
  const dir = mkdtempSync(join(tmpdir(), "codexbun-updates-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("the exact signed bytes, key and stable platform metadata are required", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const payload = JSON.stringify(release);
  const signature = sign(null, Buffer.from(payload), privateKey).toString("base64");
  const raw = JSON.stringify({ payload, signature, keyId: "codexbun-1" });
  const check = (message: string, sig: string) =>
    verify(null, Buffer.from(message), publicKey, Buffer.from(sig, "base64"));
  expect(await verifyRelease(raw, check)).toEqual(release);
  await expect(verifyRelease(raw.replace("0.10.0", "9.99.9"), check)).rejects.toThrow();
  await expect(readSignedRelease(raw)).rejects.toThrow();
  expect(() =>
    validateRelease({ ...release, windows: { ...release.windows, tag: "../bad" } }),
  ).toThrow();
  expect(() =>
    validateRelease({ ...release, android: { ...release.android, versionCode: 0 } }),
  ).toThrow();
  expect(newer("0.10.0", "0.9.9")).toBe(true);
  expect(newer("0.9.10", "0.10.0")).toBe(false);
  expect(newer("0.10.0", "0.10.0")).toBe(false);
  expect(newer("1.0.0-rc", "0.9.9")).toBe(false);
});
test("idle scheduling coalesces checks and remembers manual mode", async () => {
  vi.useFakeTimers();
  const userData = directory();
  const readEnvelope = vi.fn(async () => signedEnvelope());
  const options = { userData, version: "0.10.0", enabled: true, reveal: vi.fn(), readEnvelope };
  const controller = createAppUpdates(options);
  controller.start();
  controller.start();
  await vi.advanceTimersByTimeAsync(59999);
  expect(readEnvelope).not.toHaveBeenCalled();
  controller.request({ action: "check" });
  controller.request({ action: "check" });
  await vi.advanceTimersByTimeAsync(1);
  expect(readEnvelope).toHaveBeenCalledTimes(1);
  expect(controller.request({ action: "read" }).phase).toBe("latest");
  controller.request({ action: "mode", mode: "manual" });
  controller.close();
  const reopened = createAppUpdates(options);
  reopened.start();
  await vi.advanceTimersByTimeAsync(86400000);
  expect(reopened.request({ action: "read" }).mode).toBe("manual");
  expect(readEnvelope).toHaveBeenCalledTimes(1);
  reopened.close();
});
test("a disabled build never touches the feed; closing suppresses late check results", async () => {
  const deferred = Promise.withResolvers<string>();
  const readEnvelope = vi.fn(() => deferred.promise);
  const options = {
    userData: directory(),
    version: "0.0.6",
    enabled: false,
    reveal: vi.fn(),
    readEnvelope,
  };
  expect(createAppUpdates(options).request({ action: "check" }).phase).toBe("disabled");
  expect(readEnvelope).not.toHaveBeenCalled();
  const app = createAppUpdates({ ...options, enabled: true });
  app.request({ action: "check" });
  app.close();
  deferred.resolve(signedEnvelope());
  await deferred.promise;
  expect(app.request({ action: "read" }).version).toBeUndefined();
});
test("only verified complete downloads can be revealed; no executable is launched", async () => {
  const userData = directory(),
    reveal = vi.fn();
  const controller = createAppUpdates({
    userData,
    version: "0.0.6",
    enabled: true,
    readEnvelope: async () => signedEnvelope(),
    reveal,
  });
  const phase = () => controller.request({ action: "read" }).phase;
  const fetcher = vi.fn(async () => new Response(bytes));
  vi.stubGlobal("fetch", fetcher);
  controller.request({ action: "check" });
  await vi.waitFor(() => expect(phase()).toBe("available"));
  expect(fetcher).not.toHaveBeenCalled();
  controller.request({ action: "download" });
  await vi.waitFor(() => expect(phase()).toBe("ready"));
  expect(reveal).not.toHaveBeenCalled();
  controller.request({ action: "reveal" });
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledOnce());
  writeFileSync(reveal.mock.calls[0]![0], "tampered!");
  controller.request({ action: "reveal" });
  await vi.waitFor(() => expect(phase()).toBe("error"));
  expect(reveal).toHaveBeenCalledOnce();
  controller.close();
});
test.each(["accept", "tamper", "spawn failure"])(
  "confirmed update handoff: %s",
  async (scenario) => {
    const confirm = vi.fn(async () => false);
    const launch = vi.fn(async (_path: string) => {});
    const quit = vi.fn();
    const reveal = vi.fn();
    vi.stubGlobal("fetch", async () => new Response(bytes));
    const app = createAppUpdates({
      userData: directory(),
      version: "0.0.6",
      enabled: true,
      readEnvelope: async () => signedEnvelope(),
      reveal,
      installation: { confirm, launch, quit },
    });
    const phase = () => app.request({ action: "read" }).phase;
    app.request({ action: "install" });
    expect(confirm).not.toHaveBeenCalled();
    app.request({ action: "check" });
    await vi.waitFor(() => expect(phase()).toBe("available"));
    app.request({ action: "download" });
    await vi.waitFor(() => expect(phase()).toBe("ready"));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(asset.version);
    expect(launch).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    app.request({ action: "reveal" });
    await vi.waitFor(() => expect(phase()).toBe("ready"));
    const path = reveal.mock.calls[0]![0];
    confirm.mockImplementationOnce(async () => {
      if (scenario === "tamper") writeFileSync(path, "tampered!");
      return true;
    });
    if (scenario === "spawn failure") launch.mockRejectedValueOnce(Error());
    app.request({ action: "install" });
    app.request({ action: "install" });
    await vi.waitFor(() =>
      scenario === "accept" ? expect(quit).toHaveBeenCalledOnce() : expect(phase()).toBe("error"),
    );
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(launch).toHaveBeenCalledTimes(scenario === "tamper" ? 0 : 1);
    expect(quit).toHaveBeenCalledTimes(scenario === "accept" ? 1 : 0);
    if (scenario === "accept") expect(launch).toHaveBeenCalledWith(path);
    app.close();
  },
);
test.each(["short", "tampered!", "oversized installer"])(
  "failed payload %s leaves no staged file",
  async (body) => {
    const path = directory(),
      signal = new AbortController().signal;
    vi.stubGlobal("fetch", async () => new Response(body));
    await expect(stageInstaller(path, release, signal, vi.fn())).rejects.toThrow();
    expect(await verifiedInstaller(path, asset, signal)).toBeUndefined();
    expect(readdirSync(path)).toEqual([]);
  },
);
test("metadata cannot redirect to third-party hosts", async () => {
  const fetcher = vi.fn(async () => Response.redirect("https://example.org/redirect"));
  vi.stubGlobal("fetch", fetcher);
  await expect(fetchEnvelope(new AbortController().signal)).rejects.toThrow("origin");
  expect(fetcher).toHaveBeenCalledOnce();
});
test("aborting a download after a write closes and removes staging", async () => {
  const path = directory(),
    owner = new AbortController();
  vi.stubGlobal("fetch", async () => new Response(bytes));
  await expect(stageInstaller(path, release, owner.signal, () => owner.abort())).rejects.toThrow();
  expect(readdirSync(path)).toEqual([]);
});
test("background download waits for initial idle and notifies only after the streamed copy verifies", async () => {
  vi.useFakeTimers();
  const notify = vi.fn(),
    reveal = vi.fn();
  const fetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(sink) {
            for (const piece of ["ins", "tal", "ler"])
              sink.enqueue(new TextEncoder().encode(piece));
            sink.close();
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  const confirm = vi.fn(async () => false);
  const controller = createAppUpdates({
    userData: directory(),
    version: "0.0.6",
    enabled: true,
    readEnvelope: async () => signedEnvelope(),
    reveal,
    notify,
    installation: { confirm, launch: vi.fn(), quit: vi.fn() },
  });
  controller.request({ action: "mode", mode: "download" });
  controller.start();
  await vi.advanceTimersByTimeAsync(59999);
  expect(fetcher).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("0.10.0", true));
  expect(controller.request({ action: "read" }).phase).toBe("ready");
  await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
  await vi.waitFor(() => expect(controller.request({ action: "read" }).phase).toBe("ready"));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  expect(reveal).not.toHaveBeenCalled();
  controller.close();
});

test("switching to automatic downloads stages an already available update without another check", async () => {
  const readEnvelope = vi.fn(async () => signedEnvelope());
  const app = createAppUpdates({
    userData: directory(),
    version: "0.0.6",
    enabled: true,
    readEnvelope,
    reveal: vi.fn(),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(bytes)),
  );
  app.request({ action: "check" });
  await vi.waitFor(() => expect(app.request({ action: "read" }).phase).toBe("available"));
  app.request({ action: "mode", mode: "download" });
  await vi.waitFor(() => expect(app.request({ action: "read" }).phase).toBe("ready"));
  expect(readEnvelope).toHaveBeenCalledOnce();
  app.close();
});

test("a cancelled staging request cannot swallow an immediate retry", async () => {
  const app = createAppUpdates({
    userData: directory(),
    version: "0.0.6",
    enabled: true,
    readEnvelope: async () => signedEnvelope(),
    reveal: vi.fn(),
  });
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn(async () => new Response(bytes)).mockReturnValueOnce(pending.promise);
  vi.stubGlobal("fetch", fetcher);
  app.request({ action: "check" });
  await vi.waitFor(() => expect(app.request({ action: "read" }).phase).toBe("available"));
  app.request({ action: "download" });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  app.request({ action: "cancel" });
  const retry = app.request({ action: "download" });
  pending.resolve(new Response(bytes));
  expect(retry.phase).toBe("checking");
  await vi.waitFor(() => expect(app.request({ action: "read" }).phase).toBe("ready"));
  expect(fetcher).toHaveBeenCalledTimes(2);
  app.close();
});

test("restart verifies the saved envelope and installer offline, even in manual mode", async () => {
  const userData = directory();
  const options = { userData, version: "0.0.6", enabled: true, reveal: vi.fn() };
  const fetcher = vi
    .fn(async () => new Response(bytes))
    .mockResolvedValueOnce(new Response(signedEnvelope()));
  vi.stubGlobal("fetch", fetcher);
  const app = createAppUpdates(options);
  app.request({ action: "mode", mode: "manual" });
  app.request({ action: "check" });
  await vi.waitFor(() => expect(app.request({ action: "read" }).phase).toBe("available"));
  app.request({ action: "download" });
  await vi.waitFor(() => expect(app.request({ action: "read" }).phase).toBe("ready"));
  app.close();
  const reopened = createAppUpdates(options);
  reopened.start();
  await vi.waitFor(() => expect(reopened.request({ action: "read" }).phase).toBe("ready"));
  reopened.request({ action: "reveal" });
  await vi.waitFor(() => expect(options.reveal).toHaveBeenCalledOnce());
  reopened.close();
  writeFileSync(options.reveal.mock.calls[0]![0], "tampered!");
  const damaged = createAppUpdates(options);
  damaged.start();
  await vi.waitFor(() => expect(damaged.request({ action: "read" }).phase).toBe("available"));
  damaged.close();
  const stateFile = join(userData, "app-updates", "state.json");
  writeFileSync(stateFile, readFileSync(stateFile, "utf8").replace("0.10.0", "9.10.0"));
  const invalid = createAppUpdates(options);
  invalid.start();
  await vi.waitFor(() => expect(invalid.request({ action: "read" }).phase).toBe("idle"));
  expect(invalid.request({ action: "read" }).version).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
  invalid.close();
});

test.each(["connection", "gateway", "timeout"])(
  "feed retries one transient %s failure only",
  async (failure) => {
    const raw = signedEnvelope();
    const fetcher = vi
      .fn(async () => new Response(raw))
      .mockImplementationOnce(async () => {
        if (failure === "gateway") return new Response(null, { status: 503 });
        if (failure === "timeout") throw new DOMException("timeout", "TimeoutError");
        throw new TypeError("connection reset");
      });
    vi.stubGlobal("fetch", fetcher);
    expect(await fetchEnvelope(new AbortController().signal)).toBe(raw);
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);
test("a persistent gateway failure stops after the second feed attempt", async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 502 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(fetchEnvelope(new AbortController().signal)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
test("a verified update stays available when the state cache cannot be written", async () => {
  const userData = directory();
  writeFileSync(join(userData, "app-updates"), "blocked");
  const app = createAppUpdates({
    userData,
    enabled: true,
    version: "0.0.11",
    reveal: vi.fn(),
    readEnvelope: async () => signedEnvelope(),
  });
  app.request({ action: "check" });
  await vi.waitFor(() =>
    expect(app.request({ action: "read" })).toMatchObject({
      phase: "available",
      version: asset.version,
    }),
  );
  app.close();
});
test("a cancelled feed or Retry-After response never triggers another request", async () => {
  const fetcher = vi.fn(
    async () => new Response(null, { status: 503, headers: { "Retry-After": "60" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(fetchEnvelope(AbortSignal.abort())).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await expect(fetchEnvelope(new AbortController().signal)).rejects.toThrow("503");
  expect(fetcher).toHaveBeenCalledOnce();
});
test("an interrupted feed is read again without joining bytes across attempts", async () => {
  const raw = signedEnvelope();
  const fetcher = vi
    .fn(async () => new Response(raw))
    .mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1]));
            },
            pull(controller) {
              controller.error(new Error("reset"));
            },
          }),
        ),
    );
  vi.stubGlobal("fetch", fetcher);
  expect(await fetchEnvelope(new AbortController().signal)).toBe(raw);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("local driver offers require an explicit matching action and idle computer; updates coalesce and recheck", async () => {
  const target = "0.84.0";
  const offer = { installed: "0.73.7", target };
  const done = Promise.withResolvers<void>();
  const driver = {
    inspect: vi.fn().mockResolvedValueOnce(offer).mockResolvedValue({ installed: target }),
    busy: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
    update: vi.fn(() => done.promise),
  };
  const app = createAppUpdates({
    userData: directory(),
    version: "0.0.14",
    enabled: true,
    reveal: vi.fn(),
    driver,
  });
  try {
    app.start();
    const read = () => app.request({ action: "read" });
    await vi.waitFor(() => expect(read().driver).toEqual(offer));
    app.request({ action: "updateDriver", target: "1.0.0" });
    const update = () => app.request({ action: "updateDriver", target });
    expect(update().driver?.error).toBe("busy");
    expect(driver.update).not.toHaveBeenCalled();
    expect(update().driver?.updating).toBe(true);
    update();
    expect(driver.update).toHaveBeenCalledExactlyOnceWith(
      offer.installed,
      target,
      expect.any(AbortSignal),
    );
    done.resolve();
    await vi.waitFor(() => expect(read().driver).toEqual({ installed: target }));
    expect(read().phase).toBe("idle");
  } finally {
    app.close();
  }
});
