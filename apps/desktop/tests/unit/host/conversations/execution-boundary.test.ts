import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-language-service";
import { expect, test } from "vite-plus/test";

const host = fileURLToPath(new URL("../../../../src/host/", import.meta.url));
const config = fileURLToPath(new URL("../../../../tsconfig.json", import.meta.url));
const project = ts.getParsedCommandLineOfConfigFile(
  config,
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  },
);
if (!project) throw new Error(`Could not load ${config}`);
const { options } = project;
const resolutionCache = ts.createModuleResolutionCache(
  dirname(config),
  (file) => (ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase()),
  options,
);

function assertNoHostImports(root: string, forbidden: readonly string[]) {
  const directory = join(host, root);
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((file) =>
    /\.[cm]?[jt]sx?$/.test(file),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const source = join(directory, file);
    // Inspect source before transpilation erases type imports and re-exports.
    // The preprocessor also finds literal import() calls.
    const { importedFiles } = ts.preProcessFile(readFileSync(source, "utf8"), true, true);
    for (const { fileName } of importedFiles) {
      const target = ts.resolveModuleName(fileName, source, options, ts.sys, resolutionCache)
        .resolvedModule?.resolvedFileName;
      // Flag relative or @host imports even when the forbidden target is missing.
      const attempted = fileName.startsWith("@host/")
        ? resolve(host, fileName.slice("@host/".length))
        : fileName.startsWith(".")
          ? resolve(dirname(source), fileName)
          : undefined;
      for (const path of new Set([target, attempted])) {
        if (!path) continue;
        const [root, sibling] = relative(host, path).split(sep);
        const domain = root === ".." ? sibling?.toLowerCase() : root.toLowerCase();
        expect(forbidden, `${relative(host, source)} → ${fileName}`).not.toContain(domain);
      }
    }
  }
}

const layers = ["app", "workspace", "orchestration", "codex", "tools", "platform"] as const;
const allowed: Record<(typeof layers)[number], readonly string[]> = {
  app: layers,
  workspace: ["orchestration", "codex", "tools", "platform"],
  orchestration: [],
  codex: ["platform"],
  tools: ["platform"],
  platform: [],
};
test.each(layers)(
  "host/%s respects dependency direction including type and literal dynamic imports",
  (layer) => {
    assertNoHostImports(layer, [
      "renderer",
      "index.ts",
      ...layers.filter((other) => other !== layer && !allowed[layer].includes(other)),
    ]);
  },
);

test("execution and delegation stay outside workspace", () => {
  for (const folder of ["execution", "delegation"])
    expect(existsSync(join(host, "workspace", folder))).toBe(false);
});
