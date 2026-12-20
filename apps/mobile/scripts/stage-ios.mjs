import { spawnSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [target] = process.argv.slice(2);
if (process.argv.length !== 3 || !target?.trim() || target.startsWith("-")) {
  throw Error("Usage: node apps/mobile/scripts/stage-ios.mjs <new-directory>");
}
const root = fileURLToPath(new URL("../../../", import.meta.url));
const destination = resolve(target);
const mobile = "apps/mobile";
const profiles = `${mobile}/scripts/ios-profiles.json`;
const lan = `${mobile}/modules/codexbun-lan`;
const workspaces = [mobile, "packages/mobile-protocol", "packages/presentation"];
const files = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  ...workspaces.map((path) => `${path}/package.json`),
  "asset/CodexBun-mobile.png",
  "asset/CodexBun-adaptive.png",
  `${mobile}/app.config.ts`,
  `${mobile}/app.json`,
  profiles,
  `${mobile}/tsconfig.json`,
  `${mobile}/src/assets/composer-resource-icons.ttf`,
  // Expo resolves these plugins even when generating only the iOS project.
  `${mobile}/plugins/withPlainAndroidSplash.cjs`,
  `${mobile}/plugins/withWorkDatabase.cjs`,
  `${mobile}/plugins/work-database.pro`,
  `${lan}/expo-module.config.json`,
  `${lan}/Package.swift`,
  `${lan}/ios/CodexBunLan.podspec`,
  `${lan}/ios/LanContract.swift`,
  `${lan}/ios/LanModule.swift`,
  `${lan}/ios/LanSession.swift`,
  `${lan}/ios/LanTrust.swift`,
  `${lan}/ios/Tests/LanTrustTests.swift`,
];

// Check every component, not just the leaf: a parent may be a symlink or junction.
function source(path) {
  let current = root;
  for (const part of path.split("/")) {
    current = join(current, part);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) {
      throw Error(`Refusing linked input: ${path}`);
    }
  }
  return current;
}

const excludedDir = /^(?:node_modules|dist|build|tests?|__tests__|fixtures|__mocks__|android)$/i;
const excludedFile = /(?:^|\.)(?:test|spec|android|local|secrets?|credentials?)\./i;
function collectSources(path, recursive) {
  for (const entry of readdirSync(source(path), { withFileTypes: true })) {
    const name = entry.name;
    if (entry.isSymbolicLink()) throw Error(`Refusing link: ${path}/${name}`);
    if (name.startsWith(".") || excludedDir.test(name)) continue;
    if (entry.isDirectory() && recursive) collectSources(`${path}/${name}`, true);
    if (entry.isFile() && /^[\w.-]+\.tsx?$/.test(name) && !excludedFile.test(name)) {
      files.push(`${path}/${name}`);
    }
  }
}
collectSources(`${mobile}/src`, true);
for (const path of workspaces.slice(1)) collectSources(path, false);
for (const path of files) {
  if (!lstatSync(source(path)).isFile()) throw Error(`Expected a regular file: ${path}`);
}

const manifest = JSON.parse(readFileSync(source("package.json"), "utf8"));
delete manifest.scripts;
const workspace = readFileSync(source("pnpm-workspace.yaml"), "utf8");
const packages = /^packages:\r?\n(?:  - [^\r\n]+\r?\n)+/;
if (!packages.test(workspace)) throw Error("Unexpected pnpm workspace layout");
const members = workspaces.map((path) => `  - ${path}\n`).join("");
const scoped = workspace.replace(packages, `packages:\n${members}`);

// Non-recursive creation refuses existing destinations, including dangling links.
if (lstatSync(dirname(destination)).isSymbolicLink()) throw Error("Refusing linked target parent");
mkdirSync(destination, { mode: 0o700 });
for (const path of files) {
  const output = join(destination, path === profiles ? `${mobile}/eas.json` : path);
  mkdirSync(dirname(output), { recursive: true });
  if (path === "package.json") {
    writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  } else if (path === "pnpm-workspace.yaml") {
    writeFileSync(output, scoped, { flag: "wx" });
  } else {
    copyFileSync(source(path), output, constants.COPYFILE_EXCL);
  }
}
writeFileSync(
  join(destination, ".gitignore"),
  `node_modules/
.expo/
.env*
.build/
/apps/mobile/ios/
/apps/mobile/android/
*.p8
*.p12
*.pfx
*.pem
*.key
*.cer
*.mobileprovision
*.provisionprofile
*.jks
*.keystore
credentials.json
GoogleService-Info.plist
google-services.json
`,
  { flag: "wx" },
);

const result = spawnSync(
  "pnpm",
  ["install", "--lockfile-only", "--offline", "--ignore-scripts", "--no-frozen-lockfile"],
  { cwd: destination, shell: false, stdio: "inherit" },
);
if (result.error) throw result.error;
if (result.status !== 0) {
  throw Error(
    `Staged lockfile pruning failed (${result.signal ?? result.status}). Do not use this stage.`,
  );
}
console.log(`Staged ${files.length + 1} files in ${destination}`);
