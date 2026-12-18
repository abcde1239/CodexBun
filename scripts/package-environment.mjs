import { readdirSync, existsSync, lstatSync, readFileSync } from "node:fs";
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

export function assertBundledPets(directory) {
  const pets = readdirSync(directory, { withFileTypes: true });
  if (pets.length !== 1 || pets[0].name !== "bun" || !pets[0].isDirectory())
    throw new Error("Only the Bun rabbit may be bundled as a desktop pet.");

  const files = readdirSync(join(directory, "bun"), { withFileTypes: true });
  const expected = ["pet.json", "spritesheet.png"];
  if (
    files.length !== expected.length ||
    files.some((file) => !file.isFile() || !expected.includes(file.name))
  )
    throw new Error("Expected only the Bun manifest and sprite sheet.");
  for (const name of expected) {
    const source = readFileSync(new URL(`../asset/pets/bun/${name}`, import.meta.url));
    if (!source.equals(readFileSync(join(directory, "bun", name))))
      throw new Error(`Packaged Bun asset does not match the original: ${name}`);
  }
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
