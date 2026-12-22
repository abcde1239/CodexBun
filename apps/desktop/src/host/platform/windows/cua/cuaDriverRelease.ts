import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fromBufferPromise } from "yauzl";

export const baselineVersion = "0.52.0";
export const executableNames = [
  "cua-driver.exe",
  "cua-driver-uia.exe",
  "cua-cursor-theme.exe",
] as const;
export const sdkNames = [
  "cua_driver_sdk.dll",
  "cua_driver_node_runtime.node",
  "cua_driver_abi.h",
] as const;
export const maxFileBytes = 40 * 1024 * 1024;
export const sha256 = /^[0-9a-f]{64}$/;
export type Arch = "x86_64" | "arm64";
export type FileDigests = Record<(typeof executableNames)[number], string>;
type VerifiedRelease = { archive: string; files: FileDigests };
type ReleaseAsset = { version: string; archive: string; size?: number };

// GitHub asset digests and per-file digests from the matching verified Windows archives.
export const knownReleases: Record<string, Record<Arch, VerifiedRelease>> = {
  "0.52.0": {
    x86_64: {
      archive: "788178cbdcce4de0121f6d04ef6cb5e9d512503371e60a70563aa6f69cdd50af",
      files: {
        "cua-driver.exe": "700957a196efddf41d6fd1f7388ed7aac5e7f4112745fe3930df5ecbdbb2c170",
        "cua-driver-uia.exe": "9ef39bb276c12ab92143a41698fbdb6684f719a71d29fe23397e7778348cdd92",
        "cua-cursor-theme.exe": "5c63f006f08c33e602236e6b503a90ede7d3bda6d02a2a68d71fefd4dfb717d7",
      },
    },
    arm64: {
      archive: "73e0a7daae34b81a15aa16d3827cb44b975254130906f99dfcd49ea4c518d40c",
      files: {
        "cua-driver.exe": "b4cd1808d32adc3608b6d50bcf77c35d334690bea10ade160e8bd1985250d320",
        "cua-driver-uia.exe": "4996c5d78bdfa7a7dbe833267f90e186011ee64e98fff4724bfbd928996edbee",
        "cua-cursor-theme.exe": "b41a94bdd4c2485457ae6d007b3751b633f8047051f15821b1c86eb5374aa994",
      },
    },
  },
  "0.84.0": {
    x86_64: {
      archive: "2a5851a2e7dc54d9d6704e62326e8e75b877baf9d23bef5449de6c224a411068",
      files: {
        "cua-cursor-theme.exe": "c7902753c4fea877466ff5ec25c8a2ff0225780bb69df269e94172e36989a1f5",
        "cua-driver-uia.exe": "6255d7be443d0e6bd196d8550f44717e51fd8465b7e87ba8d29f4e60572d75fd",
        "cua-driver.exe": "f02a231cff8fbf4a5fdb95b9eded8c281858e80820871c179d77d1e54c6396d8",
      },
    },
    arm64: {
      archive: "175d7233d53e0fb013babbe951d9e038055d9d1d4c5b48f9f31085b9aba723a6",
      files: {
        "cua-cursor-theme.exe": "bfbfa535144fa7e96cea1bd353cd38f31dfcc74aae93aac8ec4ae79a33400c3e",
        "cua-driver-uia.exe": "7b1d11272dcfcef21bdb861fe8f88dea288275802ccd724290df32c69a93b2b2",
        "cua-driver.exe": "0c50f0e9cb7fb60294353a3f8ce703afc894bbb0735aeda26cd5409aa4ca4268",
      },
    },
  },
  "0.73.7": {
    x86_64: {
      archive: "6c631eabe1504c613d16567a2df245c441a7f37f11ca7818416e5085f9b2d8c3",
      files: {
        "cua-driver.exe": "343d6e7667e2851e3c914c43bbdc9589220c9369e686665595c49f868e185042",
        "cua-driver-uia.exe": "66fe3ef9e929b5a608679d4c6590cbe49c16469708d8b4dfe9d52a15da802e8d",
        "cua-cursor-theme.exe": "ba595af1c7659664806e1f2fcd39518eea0cac88675852c81059f9e93a568131",
      },
    },
    arm64: {
      archive: "61699be20963de8b535d60717da7c5205e416656da2d4e112dd13ccf46590190",
      files: {
        "cua-driver.exe": "a5347f729c59f60bce890511d5f0a8bda6864a66c130a554d1d4e75b742640d8",
        "cua-driver-uia.exe": "ad976391ac9352f05131e91bd38104bb4868640c4f8149e58973ccd9dc8f1ff5",
        "cua-cursor-theme.exe": "71255d4220b054b691853fb5a7e78fc6ec464a07c6063121b50645bcf593b34d",
      },
    },
  },
};

const apiUrl = "https://api.github.com/repos/trycua/cua/releases";
const tagPrefix = "cua-driver-rs-v";
const options = { redirect: "manual", cache: "no-store" } as const;

export function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function compareVersions(a: string, b: string) {
  const [, minorA, patchA] = a.split(".").map(Number);
  const [, minorB, patchB] = b.split(".").map(Number);
  return minorA - minorB || patchA - patchB;
}

export function compatibleVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^0\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/.test(value) &&
    compareVersions(value, baselineVersion) >= 0
  );
}

function assetUrl(version: string, arch: Arch) {
  return (
    "https://github.com/trycua/cua/releases/download/" +
    tagPrefix +
    version +
    "/cua-driver-rs-" +
    version +
    "-windows-" +
    arch +
    "-binary.zip"
  );
}

function readRelease(item: unknown, arch: Arch): ReleaseAsset | undefined {
  const release = asObject(item);
  const tag = release.tag_name;
  if (typeof tag !== "string" || !tag.startsWith(tagPrefix) || release.draft !== false) return;
  const version = tag.slice(tagPrefix.length);
  if (!compatibleVersion(version)) return;
  // The plain stable driver tags may be flagged to preserve the monorepo Latest pointer.
  if (
    release.prerelease !== false &&
    !(
      release.prerelease === true &&
      typeof release.body === "string" &&
      /GitHub's label is used only to keep this monorepo's repository-wide [^\r\n]+\r?\npointer from switching between independently released products\. A plain Cua\s+Driver SemVer is a stable release/.test(
        release.body,
      )
    )
  )
    return;
  const url = assetUrl(version, arch);
  if (!Array.isArray(release.assets)) return;
  const matches = release.assets
    .map(asObject)
    .filter((asset) => asset.name === url.split("/").at(-1));
  if (matches.length !== 1) return;
  const [asset] = matches;
  if (
    asset.state !== "uploaded" ||
    asset.browser_download_url !== url ||
    typeof asset.digest !== "string" ||
    !asset.digest.startsWith("sha256:") ||
    !sha256.test(asset.digest.slice(7)) ||
    typeof asset.size !== "number" ||
    !Number.isInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > maxFileBytes
  )
    return;
  const archive = asset.digest.slice(7);
  const known = knownReleases[version]?.[arch];
  if (known && known.archive !== archive) return;
  return { version, archive, size: asset.size };
}

async function responseBytes(response: Response, limit: number, label: string) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(label + " failed (HTTP " + response.status + ").");
  }
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error("Oversized " + label + ".");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks, length);
}

async function metadata(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    ...options,
    signal,
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  const bytes = await responseBytes(response, 8 * 1024 * 1024, "cua-driver release metadata");
  return {
    data: JSON.parse(bytes.toString("utf8")) as unknown,
    hasNext: /;\s*rel="next"/.test(response.headers.get("link") ?? ""),
  };
}

export async function findReleases(arch: Arch, signal: AbortSignal) {
  const found = new Map<string, ReleaseAsset>();
  for (let page = 1; page <= 3; page++) {
    const { data, hasNext } = await metadata(apiUrl + "?per_page=100&page=" + page, signal);
    if (!Array.isArray(data)) throw new Error("Invalid cua-driver release metadata.");
    for (const item of data) {
      const candidate = readRelease(item, arch);
      if (candidate && candidate.version !== baselineVersion)
        found.set(candidate.version, candidate);
    }
    if (!hasNext || found.size >= 4) break;
  }
  return [...found.values()].sort((a, b) => compareVersions(b.version, a.version)).slice(0, 4);
}

export async function findRelease(version: string, arch: Arch, signal: AbortSignal) {
  const { data } = await metadata(apiUrl + "/tags/" + tagPrefix + version, signal);
  const release = readRelease(data, arch);
  if (release?.version !== version)
    throw new Error("No verified official cua-driver asset for " + version + ".");
  return release;
}

export async function extractRelease(
  dir: string,
  arch: Arch,
  release: ReleaseAsset,
  signal: AbortSignal,
  write: (name: string, stream: Readable) => Promise<void> = (name, stream) =>
    pipeline(stream, createWriteStream(join(dir, name), { flags: "wx" }), { signal }),
) {
  let response = await fetch(assetUrl(release.version, arch), { ...options, signal });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    const location = new URL(response.headers.get("location") ?? "");
    if (
      location.origin !== "https://release-assets.githubusercontent.com" ||
      location.username ||
      location.password
    )
      throw new Error("Unexpected cua-driver release redirect.");
    response = await fetch(location, { ...options, signal });
  }
  const bytes = await responseBytes(response, release.size ?? maxFileBytes, "cua-driver download");
  if (
    (release.size !== undefined && bytes.length !== release.size) ||
    createHash("sha256").update(bytes).digest("hex") !== release.archive
  )
    throw new Error("cua-driver archive SHA-256 mismatch.");
  const archive = await fromBufferPromise(bytes, { strictFileNames: true });
  const expected = new Set<string>([...executableNames, ...sdkNames]);
  try {
    if (archive.entryCount !== expected.size) throw new Error("Unexpected cua-driver ZIP layout.");
    for await (const entry of archive.eachEntry()) {
      signal.throwIfAborted();
      const name = entry.fileName;
      const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (
        !expected.delete(name) ||
        entry.isEncrypted() ||
        entry.uncompressedSize <= 0 ||
        entry.uncompressedSize > maxFileBytes ||
        (kind !== 0 && kind !== 0o100000) ||
        entry.externalFileAttributes & 0x410
      )
        throw new Error("Invalid cua-driver ZIP entry: " + name);
      if (executableNames.some((exe) => exe === name)) {
        await write(name, await archive.openReadStreamPromise(entry));
      }
    }
    if (expected.size) throw new Error("Incomplete cua-driver ZIP layout.");
  } finally {
    archive.close();
  }
}
