export const releases = "https://github.com/abcde1239/CodexBun/releases";
export const feedUrl = `${releases}/latest/download/signed-update.json`;
export const feedLimit = 16384;
export const interval = 12 * 60 * 60 * 1000;
export const assets = {
  windows: "CodexBun-Windows-x64-Setup.exe",
  android: "CodexBun-Android.apk",
} as const;
export type Target = keyof typeof assets;
export type UpdateAsset = { tag: string; version: string; bytes: number; sha256: string };
export type Release = {
  product: "CodexBun";
  schemaVersion: 1;
  channel: "stable";
  windows: UpdateAsset & { arch: "x64" };
  android: UpdateAsset & { versionCode: number; package: "dev.codexbun.companion" };
};
export type Verify = (message: string, signature: string) => boolean | Promise<boolean>;
export const assetUrl = (release: Release, target: Target) =>
  `${releases}/download/${release[target].tag}/${assets[target]}`;
const stable = /^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/;
export function newer(version: string, local: string) {
  if (!stable.test(version) || !stable.test(local)) return false;
  const current = local.split(".").map(Number);
  for (const [i, n] of version.split(".").map(Number).entries())
    if (n !== current[i]) return n > current[i];
  return false;
}
export function validateRelease(value: Release): Release {
  if (
    value?.product !== "CodexBun" ||
    value.schemaVersion !== 1 ||
    value.channel !== "stable" ||
    value.windows?.arch !== "x64" ||
    value.android?.package !== "dev.codexbun.companion" ||
    !Number.isSafeInteger(value.android.versionCode) ||
    value.android.versionCode <= 0 ||
    value.android.versionCode > 2100000000
  )
    throw Error("Unexpected release target");
  for (const asset of [value.windows, value.android]) {
    if (
      typeof asset.version !== "string" ||
      !stable.test(asset.version) ||
      typeof asset.tag !== "string" ||
      !/^v?\d{1,8}(?:\.\d{1,8}){2,3}$/.test(asset.tag) ||
      typeof asset.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(asset.sha256) ||
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes < 1 ||
      asset.bytes > 512 * 1024 * 1024
    )
      throw Error("Invalid release metadata");
  }
  return value;
}
export async function verifyRelease(raw: string, verify: Verify): Promise<Release> {
  if (raw.length > feedLimit) throw Error("Update metadata too large");
  const { payload, keyId, signature } = JSON.parse(raw);
  if (
    keyId !== "codexbun-1" ||
    typeof payload !== "string" ||
    typeof signature !== "string" ||
    !/^[a-zA-Z0-9+/]{86}==$/.test(signature) ||
    !(await verify(payload, signature))
  )
    throw Error("Unverified release");
  return validateRelease(JSON.parse(payload));
}
