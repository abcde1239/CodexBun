import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Expo's dependency graph includes build helpers. Preserve upstream notices offline,
// grouping identical texts so repeated versions do not inflate the APK.
const mobile = fileURLToPath(new URL("../", import.meta.url));
const app = realpathSync(join(mobile, "package.json"));
const read = (file) => readFileSync(file, "utf8").trim();
const notices = new Map([[read(join(mobile, "../../LICENSE")), new Set(["CodexBun"])]]);
const seen = new Set();
const metadata = new Set();
function visit(manifest) {
  const file = realpathSync(manifest);
  if (seen.has(file)) return;
  seen.add(file);
  const { name, version, dependencies, license, licenses, repository } = JSON.parse(read(file));
  if (file !== app && !name.startsWith("@codexbun/")) {
    const dir = dirname(file);
    const label = `${name} ${version}`;
    const texts = readdirSync(dir, { withFileTypes: true })
      .filter(
        (item) =>
          item.isFile() &&
          /^(licen[cs]e|copying|notice|ThirdPartyNoticeText)([-.].+)?$/i.test(item.name),
      )
      .map((item) => read(join(dir, item.name)));
    // The Metro and React Native workspaces share Meta's MIT notice, but
    // individual modules such as metro-runtime omit the monorepo license file.
    if (
      !texts.length &&
      license === "MIT" &&
      /^git\+https:\/\/github\.com\/react\/(metro|react-native)\.git$/.test(repository?.url)
    )
      texts.push(read(join(dirname(findPackageJSON("react-native", app)), "LICENSE")));
    if (!texts.length) {
      const type = license ?? licenses?.[0]?.type;
      if (typeof type !== "string") throw new Error(`Missing license metadata for ${label}`);
      metadata.add(`${label}: ${type}`);
    }
    for (const text of texts) {
      if (!text) throw new Error(`Empty notice for ${label}`);
      if (!notices.has(text)) notices.set(text, new Set());
      notices.get(text).add(label);
    }
  }
  for (const dep of Object.keys(dependencies ?? {}).sort()) visit(findPackageJSON(dep, file));
}
visit(app);
const output = join(mobile, "android/app/src/main/assets/licenses");
mkdirSync(output, { recursive: true });
const sections = [...notices].map(
  ([text, packages]) => `${[...packages].sort().join(", ")}\n\n${text}`,
);
sections.push(
  "Additional dependency metadata\n\n" +
    [...metadata].sort((a, b) => a.localeCompare(b, "en")).join("\n"),
);
writeFileSync(join(output, "CodexBun.txt"), sections.join("\n\n---\n\n") + "\n");
