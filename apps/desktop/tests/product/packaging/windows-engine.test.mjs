import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const compiler =
  process.platform === "win32" &&
  join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
const source = fileURLToPath(
  new URL("../../../scripts/windows-installer/Setup.cs", import.meta.url),
);
const fixture = fileURLToPath(new URL("./windows-engine-fixture.cs", import.meta.url));
const compilerOptions = [
  "/nologo",
  "/platform:x64",
  "/codepage:65001",
  "/optimize+",
  "/reference:System.Windows.Forms.dll",
];
const run = (file, args, options = {}) =>
  execFileSync(file, args, { windowsHide: true, encoding: "utf8", timeout: 20_000, ...options });

test.skipIf(!compiler || !existsSync(compiler))(
  "Windows engine setup verifies CLI health, handles consent and keeps silent setup inert",
  () => {
    const temp = realpathSync(tmpdir());
    const prefix = "codexbun-engine-fixture-";
    const root = mkdtempSync(join(temp, prefix));
    try {
      const testExe = join(root, "EngineFixture.exe");
      const setupExe = join(root, "CheckEngine.exe");
      run(compiler, [
        ...compilerOptions,
        "/target:exe",
        "/main:EngineFixture",
        "/out:" + testExe,
        source,
        fixture,
      ]);
      expect(run(testExe, [root])).toMatch(/\d+ engine assertions passed\./);

      run(compiler, [...compilerOptions, "/target:winexe", "/out:" + setupExe, source]);
      // A broken configured CLI would reach a modal without the silent early return.
      const env = { ...process.env, CODEXBUN_CODEX_BINARY: join(root, "missing override.exe") };
      for (const flag of ["/SILENT", "/VERYSILENT", "--silent"])
        run(setupExe, [flag], { env, timeout: 4000 });
      run(setupExe, ["--lang=en"], {
        env: { ...env, CODEXBUN_CODEX_BINARY: join(root, "codexbun-fixture-good.exe") },
        timeout: 15_000,
      });
    } finally {
      const resolved = realpathSync(root);
      expect(dirname(resolved)).toBe(temp);
      expect(basename(resolved).startsWith(prefix)).toBe(true);
      rmSync(resolved, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  45_000,
);
