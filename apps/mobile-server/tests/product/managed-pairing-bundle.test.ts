import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it } from "vite-plus/test";

describe("Android invitation", () => {
  it("starts the desktop-owned service, releases its listener and restores its settings on relaunch", () => {
    execFileSync("bun", [fileURLToPath(new URL("../support/managedStartup.ts", import.meta.url))], {
      timeout: 15000,
    });
  }, 16000);
});
