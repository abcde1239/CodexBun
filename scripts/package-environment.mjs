import { readdirSync, existsSync, lstatSync } from "node:fs";
import { basename, join } from "node:path";

// Application settings stay at runtime. The Android client identity is an explicit public input.
export function releaseEnvironment(target, source = process.env) {
  const keys = [
    "PATH",
    "PATHEXT",
    "COMSPEC",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "OS",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "HOMEDRIVE",
    "HOMEPATH",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
    "COMMONPROGRAMW6432",
  ];
  if (target === "android")
    keys.push(
      "ANDROID_HOME",
      "ANDROID_SDK_ROOT",
      "JAVA_HOME",
      "GRADLE_USER_HOME",
      "CODEXBUN_ANDROID_EXPO_PROJECT_ID",
      "CODEXBUN_ANDROID_GOOGLE_SERVICES_FILE",
    );
  if (target === "windows") keys.push("ISCC");
  const allowed = new Set(keys);
  const env = Object.fromEntries(
    Object.entries(source).filter(([name]) => allowed.has(name.toUpperCase())),
  );
  return { ...env, CI: "1", EXPO_NO_DOTENV: "1", EXPO_NO_CLIENT_ENV_VARS: "1" };
}

export function assertPublicAssets(directory) {
  if (!existsSync(directory)) return;
  if (lstatSync(directory).isSymbolicLink())
    throw new Error("Linked package asset directory: " + basename(directory));
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (/\.codexbun-theme$/i.test(entry.name))
      throw new Error(
        "User theme packages cannot be included in package assets: " + basename(path),
      );
    if (/^(?:\.env(?:\..*)?|binding\.sqlite(?:-(?:wal|shm|journal))?)$/i.test(entry.name))
      throw new Error(
        "Local configuration cannot be included in package assets: " + basename(path),
      );
    if (entry.isSymbolicLink()) throw new Error("Linked package asset: " + entry.name);
    if (entry.isDirectory()) assertPublicAssets(path);
  }
}
