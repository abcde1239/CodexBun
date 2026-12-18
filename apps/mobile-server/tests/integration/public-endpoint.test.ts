import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";

it("bounds allocation and registration, reports edge recovery, and releases owned tunnels", () => {
  execFileSync("bun", [fileURLToPath(new URL("../support/publicEndpoint.ts", import.meta.url))], {
    cwd: fileURLToPath(new URL("../fixtures/cloudflared", import.meta.url)),
    timeout: 5000,
  });
});
