import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pkg = require("electrobun/package.json");
const cli = join(dirname(require.resolve("electrobun/package.json")), pkg.bin.electrobun);
const launcher = spawn(process.execPath, [cli, "dev"], {
  cwd: fileURLToPath(new URL("../../", import.meta.url)),
  env: { ...process.env, CODEXBUN_NATIVE_MEMORY: "1" },
  stdio: "inherit",
  windowsHide: true,
});
launcher.once("error", (error) => {
  console.error(`Could not start CodexBun: ${error.message}`);
  process.exitCode = 1;
});
launcher.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
