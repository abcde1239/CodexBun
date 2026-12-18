import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => readFileSync(file, "utf8");

// Use the SDK's runtime, not the developer's bun on PATH. Keep upstream notices
// offline and versioned alongside the installer (oven-sh/bun, bun-v<version>/LICENSE.md).
export function stageInstallerNotices(
  payload,
  sdk = JSON.parse(read(join(desktop, ".hutch/dependencies.lock"))),
) {
  const { objects } = sdk;
  const bun = objects.find((item) => item.toolchain === "bun" && item.platform === "windows-x64");
  if (!/^\d+\.\d+\.\d+$/.test(bun?.version)) throw new Error("Missing Windows Bun SDK version");
  const sections = [];
  function include(title, file) {
    const text = read(file);
    if (!text.trim()) throw new Error(`Empty license for ${title}`);
    sections.push(`=== ${title} ===\n\n${text}`);
  }
  include("CodexBun", join(desktop, "../../LICENSE"));
  // kira-96/Inno-Setup-Chinese-Simplified-Translation at 1ace6a485174288c7416d0979cc2db1f0990f95a.
  include("ChineseSimplified.isl", new URL("./ChineseSimplified.isl.LICENSE", import.meta.url));
  include(`Bun ${bun.version}`, new URL(`./bun-${bun.version}.LICENSE`, import.meta.url));

  // Follow the installed production dependency graph, including multiple versions
  // of the same package. Electrobun ships at runtime despite being a devDependency.
  const seen = new Set();
  function visit(manifest) {
    const file = realpathSync(manifest);
    if (seen.has(file)) return;
    seen.add(file);
    const { name, version, dependencies } = JSON.parse(read(file));
    const dir = dirname(file);
    if (name === "saxes") {
      include(`${name} ${version}`, join(desktop, `assets/office/saxes-${version}.LICENSE`));
    } else if (!name.startsWith("@codexbun/")) {
      const notices = readdirSync(dir).filter((entry) =>
        /^(licen[cs]e|notice|ThirdPartyNoticeText)(\.(md|txt))?$/i.test(entry),
      );
      if (!notices.length) throw new Error(`Missing license for ${name} ${version}`);
      for (const entry of notices.sort())
        include(`${name} ${version} (${entry})`, join(dir, entry));
    }
    for (const dependency of Object.keys(dependencies ?? {}).sort()) {
      visit(findPackageJSON(dependency, file));
    }
  }
  const app = join(desktop, "package.json");
  for (const name of [...Object.keys(JSON.parse(read(app)).dependencies), "electrobun"].sort()) {
    visit(findPackageJSON(name, app));
  }
  const licenses = join(payload, "Resources/app/licenses");
  mkdirSync(licenses, { recursive: true });
  writeFileSync(join(licenses, "CodexBun.txt"), sections.join("\n\n") + "\n", { flag: "wx" });
}
