// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  applyInstallerCloudflared,
  inspectInstallerCloudflared,
} from "@host/app/installer/installerCloudflared.ts";

const mocks = vi.hoisted(() => {
  const msi = vi.fn();
  return {
    msi,
    execFile: vi.fn(),
    realpath: vi.fn(),
    lstat: vi.fn(),
    findCloudflared: vi.fn(),
    fetch: vi.fn(),
  };
});

vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));
vi.mock("node:fs/promises", () => ({ lstat: mocks.lstat, realpath: mocks.realpath }));
vi.mock("../../../../../mobile-server/src/connectivity/cloudflared.ts", () => ({
  findCloudflared: mocks.findCloudflared,
}));
vi.mock("bun:ffi", () => ({
  ptr: (buffer: Buffer) => buffer,
  dlopen: () => ({
    close: () => {},
    symbols: {
      MsiEnumRelatedProductsW: (
        _upgrade: Buffer,
        _reserved: number,
        index: number,
        product: Buffer,
      ) => {
        if (!mocks.msi() || index > 0) return 259;
        product.write("{AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA}", "utf16le");
        return 0;
      },
      MsiGetComponentPathExW: (
        _product: Buffer,
        _component: Buffer,
        _sid: null,
        _context: number,
        path: Buffer,
      ) => {
        path.write(mocks.msi().path, "utf16le");
        return mocks.msi().state ?? 3;
      },
      MsiGetProductInfoExW: (
        _product: Buffer,
        _sid: null,
        _context: number,
        _property: Buffer,
        value: Buffer,
      ) => {
        value.write(mocks.msi().version, "utf16le");
        return 0;
      },
    },
  }),
}));

const base = String.raw`C:\Program Files\cloudflared\cloudflared.exe`;
const external = String.raw`D:\portable\cloudflared.exe`;
const source =
  "winget Microsoft.PreIndexed.Package https://cdn.winget.microsoft.com/cache Microsoft.Winget.Source_8wekyb3d8bbwe";
const current = "2026.11.0";
const next = "2026.12.0";
const asset = "cloudflared-windows-amd64.msi";
const url = (release = next) =>
  "https://github.com/cloudflare/cloudflared/releases/download/" + release + "/" + asset;
const digest = "a".repeat(64);
const options = (offline = false) => ({
  userData: "",
  signal: new AbortController().signal,
  offline,
});
const isWindowsX64 = process.platform === "win32" && process.arch === "x64";

type State = {
  selected: string | null;
  registered: { version: string; path: string; state?: number } | undefined;
  version: string;
  help: string;
  source: string;
  winGetRecognizesMsi?: false;
  manifestHash: string;
  after?: () => void;
};
let state: State;

function release(releaseTag = next, overrides = {}) {
  return Response.json({
    draft: false,
    prerelease: false,
    tag_name: releaseTag,
    assets: [
      {
        name: asset,
        browser_download_url: url(releaseTag),
        digest: "sha256:" + digest,
        size: 20_000_000,
        state: "uploaded",
        ...overrides,
      },
    ],
  });
}

function writes() {
  return mocks.execFile.mock.calls
    .map(([, args]) => args)
    .filter(([command]) => ["install", "upgrade", "repair"].includes(command));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("Bun", {});
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubEnv("CLOUDFLARED_PATH", undefined);
  vi.stubEnv("LOCALAPPDATA", String.raw`C:\Fixture Data`);
  vi.stubEnv("ProgramW6432", String.raw`C:\Program Files`);
  vi.stubEnv("ProgramFiles", String.raw`C:\Program Files`);
  state = {
    selected: base,
    registered: { version: current, path: base },
    version: current,
    help: " cloudflared tunnel\n  --no-autoupdate  keep this binary\n  --url URL  set the origin",
    source,
    manifestHash: digest,
  };
  mocks.findCloudflared.mockImplementation(() => state.selected);
  mocks.msi.mockImplementation(() => state.registered);
  mocks.realpath.mockImplementation(async (path: string) => path);
  mocks.lstat.mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" }));
  mocks.fetch.mockImplementation(async () => release());
  mocks.execFile.mockImplementation(
    (
      _file: string,
      args: string[],
      _options: object,
      callback: (error: Error | null, result: { stdout: string }) => void,
    ) => {
      let output = "";
      switch (args[0]) {
        case "--version":
          output = "cloudflared version " + state.version + " (built today)";
          break;
        case "tunnel":
          output = state.help;
          break;
        case "source":
          output = state.source;
          break;
        case "list":
          if (state.winGetRecognizesMsi !== false && state.registered)
            output = "cloudflared  Cloudflare.cloudflared  " + state.registered.version;
          break;
        case "show":
          output = "wix\n" + url(args[args.indexOf("--version") + 1]) + "\n" + state.manifestHash;
          break;
        default:
          state.after?.();
          break;
      }
      callback(null, { stdout: output });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test(
  "checks the locally selected executable offline and keeps a compatible installation available",
  { skip: !isWindowsX64 },
  async () => {
    expect(await inspectInstallerCloudflared(options(true))).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    expect(await applyInstallerCloudflared({ action: "install" }, options(true))).toBe("existing");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.execFile.mock.calls.map(([, args]) => args)).toContainEqual(["tunnel", "--help"]);
    expect(writes()).toEqual([]);
  },
);

test(
  "keeps configured and PATH-shadowing portable executables outside MSI actions",
  { skip: !isWindowsX64 },
  async () => {
    state.selected = external;
    vi.stubEnv("CLOUDFLARED_PATH", external);
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    expect(
      await applyInstallerCloudflared(
        {
          action: "update",
          fromVersion: current,
          targetVersion: next,
        },
        options(),
      ),
    ).toBe("unavailable");
    vi.stubEnv("CLOUDFLARED_PATH", undefined);
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  },
);

test(
  "preserves a broken override and avoids updating a reparse-linked executable",
  { skip: !isWindowsX64 },
  async () => {
    state.selected = null;
    vi.stubEnv("CLOUDFLARED_PATH", external);
    expect(await inspectInstallerCloudflared(options())).toEqual({ status: "unknown" });
    expect(await applyInstallerCloudflared({ action: "install" }, options())).toBe("unavailable");
    vi.stubEnv("CLOUDFLARED_PATH", undefined);
    state.selected = base;
    mocks.realpath.mockResolvedValue(external);
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  },
);

test(
  "offers a later version only when the vendor asset and machine MSI index agree",
  { skip: !isWindowsX64 },
  async () => {
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
      availableVersion: next,
    });
    state.manifestHash = "b".repeat(64);
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    state.manifestHash = digest;
    state.source = source.replace("cdn.winget.microsoft.com", "fixture.invalid");
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    state.source = source;
    state.winGetRecognizesMsi = false;
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
    state.winGetRecognizesMsi = undefined;
    mocks.fetch.mockImplementation(async () => release(next, { digest: undefined }));
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "compatible",
      installedVersion: current,
    });
  },
);

test(
  "runs an exact consented machine MSI update and accepts only a compatible exact readback",
  { skip: !isWindowsX64 },
  async () => {
    state.after = () => {
      state.version = next;
      state.registered = { version: next, path: base };
    };
    expect(
      await applyInstallerCloudflared(
        {
          action: "update",
          fromVersion: current,
          targetVersion: next,
        },
        options(),
      ),
    ).toBe("updated");
    expect(writes()).toEqual([
      [
        "upgrade",
        "--id",
        "Cloudflare.cloudflared",
        "--exact",
        "--source",
        "winget",
        "--version",
        next,
        "--scope",
        "machine",
        "--architecture",
        "x64",
        "--installer-type",
        "wix",
        "--silent",
        "--accept-package-agreements",
        "--disable-interactivity",
        "--accept-source-agreements",
      ],
    ]);
  },
);

test(
  "refuses changed fromVersion, downgrades, stale target versions, and ambiguous compatibility",
  { skip: !isWindowsX64 },
  async () => {
    expect(
      await applyInstallerCloudflared(
        {
          action: "update",
          fromVersion: next,
          targetVersion: "2027.1.0",
        },
        options(),
      ),
    ).toBe("unavailable");
    expect(
      await applyInstallerCloudflared(
        {
          action: "repair",
          fromVersion: current,
          targetVersion: "2026.10.0",
        },
        options(),
      ),
    ).toBe("unavailable");
    expect(
      await applyInstallerCloudflared(
        {
          action: "update",
          fromVersion: current,
          targetVersion: "2027.1.0",
        },
        options(),
      ),
    ).toBe("unavailable");
    state.help = "";
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "unknown",
      installedVersion: current,
    });
    expect(writes()).toEqual([]);
  },
);

test(
  "rechecks the local executable before mutation when it changes during release lookup",
  { skip: !isWindowsX64 },
  async () => {
    mocks.fetch.mockImplementation(async () => {
      state.selected = external;
      return release();
    });
    expect(
      await applyInstallerCloudflared(
        {
          action: "update",
          fromVersion: current,
          targetVersion: next,
        },
        options(),
      ),
    ).toBe("unavailable");
    expect(writes()).toEqual([]);
  },
);

test(
  "attempts an exact non-upgrading install only when no executable or MSI is present",
  { skip: !isWindowsX64 },
  async () => {
    state.selected = null;
    state.registered = undefined;
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "missing",
      availableVersion: next,
    });
    expect(await applyInstallerCloudflared({ action: "install" }, options())).toBe("unavailable");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toEqual(
      expect.arrayContaining(["install", "--no-upgrade", "--version", next]),
    );
  },
);

test(
  "repairs an explicitly selected incompatible MSI and rejects an unconfirmed result",
  { skip: !isWindowsX64 },
  async () => {
    state.version = next;
    state.registered = { version: next, path: base };
    state.help = " cloudflared tunnel\n  --url URL";
    expect(await inspectInstallerCloudflared(options())).toEqual({
      status: "incompatible",
      installedVersion: next,
      availableVersion: next,
    });
    expect(
      await applyInstallerCloudflared({ action: "repair", targetVersion: next }, options()),
    ).toBe("unavailable");
    expect(writes()).toEqual([]);
    expect(
      await applyInstallerCloudflared(
        {
          action: "repair",
          fromVersion: next,
          targetVersion: next,
        },
        options(),
      ),
    ).toBe("unavailable");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toEqual(expect.arrayContaining(["repair", "--version", next]));
  },
);
