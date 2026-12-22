import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { machine, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  probeCuaDriver,
  verifyCuaDriverTools,
} from "@host/platform/windows/cua/cuaDriverCapabilities.ts";
import {
  executableNames,
  knownReleases,
  type Arch,
  type FileDigests,
} from "@host/platform/windows/cua/cuaDriverRelease.ts";
import {
  applyInstallerCuaDriver,
  ensureCuaDriver,
  inspectInstallerCuaDriver,
  localCuaUpdate,
  storageForCuaDriver,
} from "@host/platform/windows/cua/cuaDriverRuntime.ts";

vi.mock("node:os", async (load) => ({
  ...(await load<typeof import("node:os")>()),
  machine: vi.fn(),
  platform: vi.fn(),
}));
vi.mock("@host/platform/windows/cua/cuaDriverCapabilities.ts", async (load) => ({
  ...(await load<typeof import("@host/platform/windows/cua/cuaDriverCapabilities.ts")>()),
  probeCuaDriver: vi.fn(),
}));

const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const sdk = {
  "cua_driver_sdk.dll": strToU8("dll"),
  "cua_driver_node_runtime.node": strToU8("node"),
  "cua_driver_abi.h": strToU8("header"),
};
function fixture(arch: Arch, label: string) {
  const executables = Object.fromEntries(
    executableNames.map((name) => {
      const bytes = Buffer.alloc(128);
      bytes.writeUInt16LE(0x5a4d);
      bytes.writeUInt32LE(64, 0x3c);
      bytes.writeUInt32LE(0x4550, 64);
      bytes.writeUInt16LE(arch === "x86_64" ? 0x8664 : 0xaa64, 68);
      bytes.write(name + label, 70);
      return [name, bytes];
    }),
  );
  const entries = { ...executables, ...sdk };
  const zip = zipSync(entries);
  const files = Object.fromEntries(
    executableNames.map((name) => [name, digest(executables[name])]),
  ) as FileDigests;
  return { entries, executables, zip, files, archive: digest(zip) };
}
const baseline = fixture("x86_64", "baseline");
const armBaseline = fixture("arm64", "baseline");
const newer = fixture("x86_64", "new");
const armNewer = fixture("arm64", "new");
const arm = "arm64";
const x64 = "x86_64";
const api = "https://api.github.com/repos/trycua/cua/releases";
const knownBaseline = knownReleases["0.52.0"];
const knownCurrent = knownReleases["0.84.0"];
const knownNewer = knownReleases["0.73.7"];
const fetchRelease = vi.fn<typeof fetch>();
let root: string;

function archive(version: string, arch: Arch) {
  const name = "cua-driver-rs-" + version + "-windows-" + arch + "-binary.zip";
  return "https://github.com/trycua/cua/releases/download/cua-driver-rs-v" + version + "/" + name;
}

function announcement(version: string, arch: Arch, bytes = newer.zip) {
  const url = archive(version, arch);
  return {
    tag_name: "cua-driver-rs-v" + version,
    draft: false,
    prerelease: false,
    body: "",
    assets: [
      {
        name: url.split("/").at(-1),
        state: "uploaded",
        browser_download_url: url,
        digest: "sha256:" + digest(bytes),
        size: bytes.length,
      },
    ],
  };
}

function requestUrl(input: Parameters<typeof fetch>[0]) {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function requests() {
  return fetchRelease.mock.calls.map(([url]) => requestUrl(url));
}

function prepare(signal?: AbortSignal) {
  return ensureCuaDriver(root, signal ?? AbortSignal.timeout(5000));
}

async function writeFixture(dir: string, files: Record<string, Uint8Array>) {
  await mkdir(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(dir, name), bytes);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-cua-test-")));
  knownReleases["0.52.0"] = { x86_64: baseline, arm64: armBaseline };
  knownReleases["0.84.0"] = { x86_64: newer, arm64: armNewer };
  knownReleases["0.73.7"] = { x86_64: newer, arm64: armNewer };
  vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", undefined);
  vi.stubGlobal("fetch", fetchRelease.mockReset());
  fetchRelease.mockImplementation(async (input) => {
    const url = requestUrl(input);
    if (url.startsWith(api + "?")) return Response.json([]);
    if (url === archive("0.52.0", x64)) return new Response(Buffer.from(baseline.zip));
    if (url === archive("0.52.0", arm)) return new Response(Buffer.from(armBaseline.zip));
    throw new Error("Unexpected request: " + url);
  });
  vi.mocked(probeCuaDriver).mockReset().mockResolvedValue(undefined);
  vi.mocked(platform).mockReturnValue("win32");
  vi.mocked(machine).mockReturnValue("x86_64");
});

afterEach(async () => {
  knownReleases["0.52.0"] = knownBaseline;
  knownReleases["0.84.0"] = knownCurrent;
  knownReleases["0.73.7"] = knownNewer;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

test.each([
  ["x64", x64],
  ["x86_64", x64],
  ["arm64", arm],
  ["aarch64", arm],
] as const)(
  "selects the matching Windows archive and cached path for %s",
  async (reported, arch) => {
    vi.mocked(machine).mockReturnValue(reported);
    const result = await prepare();
    expect(result).toBe(join(root, "cua-driver", "0.52.0-windows-" + arch, executableNames[0]));
    expect(requests()).toEqual([
      api + "?per_page=100&page=1",
      archive("0.84.0", arch),
      archive("0.52.0", arch),
    ]);
    expect(probeCuaDriver).not.toHaveBeenCalled();
  },
);

test("rejects unsupported hosts and relative paths before network or filesystem setup", async () => {
  vi.mocked(platform).mockReturnValue("linux");
  await expect(prepare()).rejects.toThrow("Unsupported");
  vi.mocked(platform).mockReturnValue("win32");
  vi.mocked(machine).mockReturnValue("i686");
  await expect(prepare()).rejects.toThrow("Unsupported");
  vi.mocked(machine).mockReturnValue("x64");
  await expect(ensureCuaDriver(".")).rejects.toThrow("userData");
  vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", "relative");
  await expect(prepare()).rejects.toThrow("CODEXBUN_CUA_DRIVER_DIR");
  expect(await readdir(root)).toEqual([]);
  expect(fetchRelease).not.toHaveBeenCalled();
});

test("uses the latest pinned archive with a protocol probe when the feed is unavailable", async () => {
  fetchRelease
    .mockRejectedValueOnce(new Error("rate limited"))
    .mockResolvedValueOnce(new Response(Buffer.from(newer.zip)));
  expect(await prepare()).toContain("0.84.0-windows-x86_64");
  expect(requests()).toEqual([api + "?per_page=100&page=1", archive("0.84.0", x64)]);
  expect(probeCuaDriver).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    "0.84.0",
    expect.any(AbortSignal),
  );
});

test("only applies the consented driver update and preserves the old version when verification fails", async () => {
  const baselinePath = await prepare();
  const tag = api + "/tags/cua-driver-rs-v0.84.0";
  fetchRelease.mockReset().mockImplementation(async (input) => {
    const url = requestUrl(input);
    if (url === tag) return Response.json(announcement("0.84.0", x64));
    if (url === archive("0.84.0", x64)) return new Response(Buffer.from(newer.zip));
    throw new Error("Unexpected request: " + url);
  });
  const options = { userData: root, signal: AbortSignal.timeout(10000), offline: false };
  const action = { action: "update", fromVersion: "0.52.0", targetVersion: "0.84.0" } as const;
  vi.mocked(probeCuaDriver).mockClear();
  expect(await localCuaUpdate(root, options.signal)).toEqual({
    installed: action.fromVersion,
    target: action.targetVersion,
  });
  expect(probeCuaDriver).not.toHaveBeenCalled();
  expect(fetchRelease).not.toHaveBeenCalled();
  expect(await inspectInstallerCuaDriver(options)).toEqual({
    status: "compatible",
    installedVersion: "0.52.0",
    availableVersion: "0.84.0",
  });
  expect(requests()).toEqual([tag]);
  expect(await applyInstallerCuaDriver({ action: "install" }, options)).toBe("existing");
  expect(await applyInstallerCuaDriver({ ...action, fromVersion: "0.51.0" }, options)).toBe(
    "unavailable",
  );
  vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", join(root, "external"));
  expect(await applyInstallerCuaDriver(action, options)).toBe("unavailable");
  vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", undefined);
  expect(requests()).toEqual([tag]);

  vi.mocked(probeCuaDriver).mockRejectedValueOnce(new Error("unsupported candidate command"));
  await expect(applyInstallerCuaDriver(action, options)).rejects.toThrow("unsupported candidate");
  expect(await inspectInstallerCuaDriver({ ...options, offline: true })).toEqual({
    status: "compatible",
    installedVersion: "0.52.0",
  });
  expect(await prepare()).toBe(baselinePath);

  expect(await applyInstallerCuaDriver(action, options)).toBe("updated");
  expect(await localCuaUpdate(root, options.signal)).toEqual({ installed: action.targetVersion });
  expect(await inspectInstallerCuaDriver({ ...options, offline: true })).toEqual({
    status: "compatible",
    installedVersion: "0.84.0",
  });
  expect(await readFile(baselinePath)).toEqual(baseline.executables[executableNames[0]]);
  expect(await applyInstallerCuaDriver(action, options)).toBe("existing");
  expect(
    await applyInstallerCuaDriver(
      {
        action: "update",
        fromVersion: "0.84.0",
        targetVersion: "0.52.0",
      },
      options,
    ),
  ).toBe("existing");
  expect(requests()).toEqual([tag, tag, archive("0.84.0", x64), tag, archive("0.84.0", x64)]);
});

test("installs the highest eligible release once and reuses the private cache offline", async () => {
  fetchRelease
    .mockResolvedValueOnce(
      Response.json([
        announcement("0.98.0-rc.1", x64),
        announcement("1.2.0", x64),
        announcement("0.99.0", arm),
        { ...announcement("0.97.0", x64), draft: true },
        { ...announcement("0.96.0", x64), prerelease: true },
        announcement("0.82.0", x64),
        {
          ...announcement("0.100.0", x64),
          prerelease: true,
          body: "GitHub's label is used only to keep this monorepo's repository-wide “Latest”\npointer from switching between independently released products. A plain Cua\nDriver SemVer is a stable release",
        },
        announcement("0.51.9", x64),
      ]),
    )
    .mockResolvedValueOnce(new Response(Buffer.from(newer.zip)));
  const [exe, concurrent] = await Promise.all([prepare(), prepare()]);
  expect(concurrent).toBe(exe);
  expect(exe).toBe(join(root, "cua-driver", "0.100.0-windows-x86_64", executableNames[0]));
  expect(await readdir(dirname(exe))).toEqual([...executableNames, "verified-release.json"].sort());
  expect(await readFile(exe)).toEqual(newer.executables[executableNames[0]]);
  expect(probeCuaDriver).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(join("computer-storage", "task-")),
    "0.100.0",
    expect.any(AbortSignal),
  );
  expect(requests()).toEqual([api + "?per_page=100&page=1", archive("0.100.0", x64)]);
  expect(await readdir(join(root, "computer-storage"))).toEqual(["state.json"]);
  const installed = await storageForCuaDriver(root).manage({ action: "inventory" });
  expect(installed).toMatchObject({
    action: "inventory",
    inventory: {
      status: "ready",
      entries: [{ kind: "driver", purpose: "cua-driver 0.100.0 (x86_64)", protection: "readOnly" }],
      reclaimableBytes: 0,
    },
  });
  expect(probeCuaDriver).toHaveBeenCalledTimes(1);
  await writeFixture(join(root, "cua-driver", "0.52.0-windows-x86_64"), baseline.executables);
  fetchRelease.mockRejectedValue(new Error("offline"));
  expect(await prepare()).toBe(exe);
  expect(fetchRelease).toHaveBeenCalledTimes(2);

  const receiptPath = join(dirname(exe), "verified-release.json");
  const original = await readFile(receiptPath, "utf8");
  for (const patch of [{ format: 0 }, { version: "0.99.0" }, { arch: arm }]) {
    await writeFile(receiptPath, JSON.stringify({ ...JSON.parse(original), ...patch }));
    expect(await prepare()).toContain("0.52.0-windows-x86_64");
  }
  await writeFile(receiptPath, original);
  await writeFile(join(dirname(exe), "sidecar.dll"), "surplus");
  expect(await prepare()).toContain("0.52.0-windows-x86_64");
  await rm(join(dirname(exe), "sidecar.dll"));
  await writeFile(
    join(dirname(exe), "cua-driver-uia.exe"),
    baseline.executables["cua-driver-uia.exe"],
  );
  expect(await prepare()).toContain("0.52.0-windows-x86_64");
  expect(fetchRelease).toHaveBeenCalledTimes(2);
});

test("skips wrong digests, invalid ZIPs and architecture mismatches before probing", async () => {
  const badZip = zipSync({ ...newer.entries, "sidecar.dll": strToU8("extra") });
  fetchRelease
    .mockResolvedValueOnce(
      Response.json([
        announcement("0.77.0", x64),
        announcement("0.76.0", x64, badZip),
        announcement("0.75.0", x64, armNewer.zip),
        announcement("0.74.0", x64),
      ]),
    )
    .mockResolvedValueOnce(new Response(Buffer.from(baseline.zip)))
    .mockResolvedValueOnce(new Response(Buffer.from(badZip)))
    .mockResolvedValueOnce(new Response(Buffer.from(armNewer.zip)))
    .mockResolvedValueOnce(new Response(Buffer.from(newer.zip)));
  await expect(prepare()).resolves.toContain("0.74.0-windows-x86_64");
  expect(probeCuaDriver).toHaveBeenCalledTimes(1);
  expect(await readdir(join(root, "cua-driver"))).toEqual(["0.74.0-windows-x86_64"]);
  expect(await readdir(join(root, "computer-storage"))).toEqual(["state.json"]);
});

test("reads the next fixed API page, rejecting mismatched known digests and foreign assets", async () => {
  vi.mocked(machine).mockReturnValue("aarch64");
  const reissued = announcement("0.73.7", arm, newer.zip);
  const foreign = announcement("0.92.0", arm, armNewer.zip);
  foreign.assets[0].browser_download_url = "https://example.invalid/" + foreign.assets[0].name;
  fetchRelease
    .mockResolvedValueOnce(
      Response.json([reissued, foreign], {
        headers: { Link: '<https://example.invalid/page2>; rel="next"' },
      }),
    )
    .mockResolvedValueOnce(Response.json([announcement("0.74.0", arm, armNewer.zip)]))
    .mockResolvedValueOnce(new Response(Buffer.from(armNewer.zip)));
  await expect(prepare()).resolves.toContain("0.74.0-windows-arm64");
  expect(requests()).toEqual([
    api + "?per_page=100&page=1",
    api + "?per_page=100&page=2",
    archive("0.74.0", arm),
  ]);
});

test("falls back to baseline when the newest asset fails the command/protocol probe", async () => {
  vi.mocked(probeCuaDriver).mockRejectedValueOnce(new Error("incompatible protocol"));
  fetchRelease
    .mockResolvedValueOnce(Response.json([announcement("0.74.0", x64)]))
    .mockResolvedValueOnce(new Response(Buffer.from(newer.zip)));
  await expect(prepare()).resolves.toContain("0.52.0-windows-x86_64");
  expect(await readdir(join(root, "cua-driver"))).toEqual(["0.52.0-windows-x86_64"]);
  expect(requests()).toEqual([
    api + "?per_page=100&page=1",
    archive("0.74.0", x64),
    archive("0.52.0", x64),
  ]);
});

// Both passes stage a real Windows executable set and a separate reference archive.
test.each([false, true])(
  "authenticates imported files before probing (matches: %s)",
  async (matches) => {
    const source = join(root, "0.74.0");
    await writeFixture(source, matches ? newer.entries : baseline.entries);
    vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", source);
    fetchRelease
      .mockResolvedValueOnce(Response.json(announcement("0.74.0", x64)))
      .mockResolvedValueOnce(new Response(Buffer.from(newer.zip)));
    const result = prepare(AbortSignal.timeout(15000));
    if (matches) {
      await expect(result).resolves.toBe(
        join(root, "cua-driver", "0.74.0-windows-x86_64", executableNames[0]),
      );
    } else {
      await expect(result).rejects.toThrow("SHA-256 mismatch");
      expect(await readdir(join(root, "cua-driver"))).toEqual([]);
    }
    expect(requests()).toEqual([api + "/tags/cua-driver-rs-v0.74.0", archive("0.74.0", x64)]);
    expect(probeCuaDriver).toHaveBeenCalledTimes(matches ? 1 : 0);
  },
  20000,
);

test("imports the known baseline and newer verified files without a metadata request", async () => {
  for (const [label, release] of [
    ["0.52.0", baseline],
    ["0.73.7", newer],
  ] as const) {
    const source = join(root, label);
    const userData = join(root, "profile-" + label);
    vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", source);
    await writeFixture(source, release.entries);
    const result = await ensureCuaDriver(userData);
    expect(result).toBe(
      join(userData, "cua-driver", label + "-windows-x86_64", executableNames[0]),
    );
    await rm(source, { recursive: true, force: true });
    expect(await ensureCuaDriver(userData)).toBe(result);
  }
  expect(fetchRelease).not.toHaveBeenCalled();
  expect(probeCuaDriver).toHaveBeenCalledTimes(1);
});

test("rejects an imported directory junction and unexpected side-loaded files", async () => {
  const source = join(root, "unpacked");
  const alias = join(root, "alias");
  await writeFixture(source, baseline.entries);
  await symlink(source, alias, "junction");
  vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", alias);
  await expect(prepare()).rejects.toThrow("regular cua-driver directory");
  vi.stubEnv("CODEXBUN_CUA_DRIVER_DIR", source);
  await writeFile(join(source, "sidecar.dll"), "surplus");
  await expect(prepare()).rejects.toThrow("directory contents");
  expect(fetchRelease).not.toHaveBeenCalled();
  expect(probeCuaDriver).not.toHaveBeenCalled();
});

test("fails closed on release redirects and rejects traversal with a matching digest", async () => {
  const { "cua_driver_abi.h": header, ...rest } = newer.entries;
  const malicious = zipSync({ ...rest, "../elsewhere": header });
  fetchRelease
    .mockResolvedValueOnce(
      Response.json([announcement("0.75.0", x64, malicious), announcement("0.74.0", x64)]),
    )
    .mockResolvedValueOnce(new Response(Buffer.from(malicious)))
    .mockResolvedValueOnce(Response.redirect("https://example.org/cua.zip"))
    .mockResolvedValueOnce(Response.redirect("https://release-assets.githubusercontent.com/test"))
    .mockResolvedValueOnce(new Response(Buffer.from(baseline.zip)));
  await expect(prepare()).resolves.toContain("0.52.0-windows-x86_64");
  expect(requests()).toEqual([
    api + "?per_page=100&page=1",
    archive("0.75.0", x64),
    archive("0.74.0", x64),
    archive("0.52.0", x64),
    "https://release-assets.githubusercontent.com/test",
  ]);
  expect(probeCuaDriver).not.toHaveBeenCalled();
});

test("repairs an invalid legacy cache only with the verified official files", async () => {
  const cache = join(root, "cua-driver", "0.52.0-windows-x86_64");
  await writeFixture(cache, newer.executables);
  const result = await prepare();
  expect(result).toBe(join(cache, executableNames[0]));
  expect(await readFile(result)).toEqual(baseline.executables[executableNames[0]]);
  expect(await readdir(join(root, "cua-driver"))).toEqual([
    "0.52.0-windows-x86_64",
    expect.stringMatching(/^pending-.+-rejected$/),
  ]);
  expect(probeCuaDriver).not.toHaveBeenCalled();
});

test("cancels a waiting caller independently and allows another installer after owner cancellation", async () => {
  const owner = new AbortController();
  const started = Promise.withResolvers<void>();
  fetchRelease.mockImplementationOnce(async (_url, options) => {
    started.resolve();
    const signal = options!.signal!;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const first = prepare(owner.signal);
  await started.promise;
  await expect(prepare(AbortSignal.timeout(50))).rejects.toThrow();
  expect(owner.signal.aborted).toBe(false);
  expect(fetchRelease).toHaveBeenCalledTimes(1);
  owner.abort();
  await expect(first).rejects.toThrow();
  expect(await readdir(join(root, "cua-driver"))).toEqual([]);
  await prepare();
  expect(fetchRelease).toHaveBeenCalledTimes(4);
});

test("requires host arguments and structured snapshot and receipt fields from the MCP schemas", () => {
  const target = { pid: { type: "integer" }, window_id: { type: "integer" } };
  const action = {
    ...target,
    element_token: { type: "string", pattern: "^s[0-9a-f]{8}:[0-9]+$" },
    delivery_mode: { type: "string", enum: ["background", "foreground"] },
  };
  const tool = (name: string, properties: object, fields: string[]) => ({
    name,
    inputSchema: { type: "object", properties },
    outputSchema: { properties: Object.fromEntries(fields.map((field) => [field, {}])) },
  });
  const click = tool("click", action, ["route", "delivery", "effect"]);
  const tools = [
    tool(
      "get_window_state",
      {
        ...target,
        include_screenshot: { type: "boolean" },
        include_accessibility_tree: { type: "boolean" },
        tree_format: { type: "string", enum: ["both"] },
        max_elements: { type: "integer", minimum: 1 },
      },
      [
        "pid",
        "window_id",
        "snapshot_id",
        "tree_markdown",
        "elements",
        "elements_complete",
        "element_count",
        "truncated",
      ],
    ),
    tool("set_value", { ...action, value: { type: "string" } }, ["route", "delivery", "effect"]),
  ];
  expect(() => verifyCuaDriverTools({ tools: [...tools, click] })).not.toThrow();
  expect(() => verifyCuaDriverTools({ tools, nextCursor: "next" })).toThrow("Incomplete");
  expect(() => verifyCuaDriverTools({ tools: [...tools, click, click] })).toThrow("click");
  expect(() =>
    verifyCuaDriverTools({
      tools: [
        ...tools,
        tool("click", { ...action, delivery_mode: { type: "string", enum: ["foreground"] } }, [
          "route",
          "delivery",
          "effect",
        ]),
      ],
    }),
  ).toThrow("click");
  expect(() =>
    verifyCuaDriverTools({ tools: [...tools, tool("click", action, ["route", "effect"])] }),
  ).toThrow("click");
});
