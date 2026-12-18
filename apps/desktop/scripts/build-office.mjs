import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const assets = join(root, "assets/office");
const output = join(root, "build/office");
const manifest = JSON.parse(
  readFileSync(join(root, "src/shared/resources/bundledOfficeDefinitions.json"), "utf8"),
);
const json = (path, data) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
};

mkdirSync(output, { recursive: true });
execFileSync(
  "bun",
  [
    "--no-env-file",
    "build",
    "src/host/tools/office/cli.ts",
    "--target=bun",
    "--outfile=build/office/office.js",
  ],
  {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  },
);
for (const { name, title, description } of manifest.plugins) {
  const plugin = join(output, "plugins", name);
  json(join(plugin, ".codex-plugin/plugin.json"), {
    name,
    version: manifest.version,
    description,
    skills: "./skills",
    interface: {
      displayName: title,
      shortDescription: description,
      developerName: "CodexBun",
      category: "Productivity",
    },
  });
  const skill = join(plugin, "skills", name);
  mkdirSync(skill, { recursive: true });
  copyFileSync(join(assets, name, "SKILL.md"), join(skill, "SKILL.md"));
}
json(join(output, ".agents/plugins/marketplace.json"), {
  name: manifest.marketplace,
  interface: { displayName: "CodexBun Office" },
  plugins: manifest.plugins.map(({ name }) => ({
    name,
    source: { source: "local", path: `./plugins/${name}` },
    policy: { installation: "AVAILABLE" },
    category: "Productivity",
  })),
});

const require = createRequire(import.meta.url);
const saxes = require.resolve("saxes/package.json");
const yauzl = require.resolve("yauzl/package.json");
// fflate restricts package exports. Its Node entry lives in lib/.
const fflate = join(dirname(dirname(require.resolve("fflate"))), "package.json");
const notices = [
  saxes,
  yauzl,
  fflate,
  createRequire(saxes).resolve("xmlchars/package.json"),
  createRequire(yauzl).resolve("pend/package.json"),
];
const licenseOutput = join(output, "licenses");
mkdirSync(licenseOutput, { recursive: true });
for (const metadata of notices) {
  const { name, version } = JSON.parse(readFileSync(metadata, "utf8"));
  const license =
    name === "saxes"
      ? join(assets, `saxes-${version}.LICENSE`)
      : join(dirname(metadata), "LICENSE");
  copyFileSync(license, join(licenseOutput, `${name}-${version}.txt`));
}
