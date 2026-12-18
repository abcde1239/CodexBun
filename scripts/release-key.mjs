import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Only the release operator runs this script. Never pass key material as arguments.
function keyFile() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA)
    throw Error("Windows DPAPI is required");
  return join(process.env.LOCALAPPDATA, "CodexBunSigning", "updates-ed25519.dpapi");
}
function dpapi(operation, input) {
  const program = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${operation}($inputBytes,$null,'CurrentUser')))`;
  return Buffer.from(
    execFileSync(
      join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", program],
      { input: input.toString("base64"), encoding: "utf8", windowsHide: true },
    ),
    "base64",
  );
}
export function releaseKey() {
  const bytes = dpapi("Unprotect", readFileSync(keyFile()));
  try {
    return createPrivateKey({ key: bytes, format: "der", type: "pkcs8" });
  } finally {
    bytes.fill(0);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "--init") throw Error("Expected --init");
  const file = keyFile();
  mkdirSync(join(file, ".."), { recursive: true });
  const pair = generateKeyPairSync("ed25519");
  const bytes = pair.privateKey.export({ type: "pkcs8", format: "der" });
  try {
    writeFileSync(file, dpapi("Protect", bytes), { flag: "wx" });
  } finally {
    bytes.fill(0);
  }
  const key = createPublicKey(releaseKey());
  if (!key.equals(pair.publicKey)) throw Error("Signing identity did not round-trip");
  console.log(key.export({ type: "spki", format: "der" }).toString("base64"));
}
