import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";
import { loopbackTestIdentity } from "../support/loopbackTestIdentity";

// publicEndpoint.ts spawns one child per case: allocation, registration, rate limit, reconnect.
const tunnelChildCount = 4;
// Windows Bun can block synchronously in spawn for about 4.6 s, before the allocation timer starts.
const tunnelSubprocessTimeoutMs =
  process.platform === "win32" ? 8_000 + tunnelChildCount * 6_000 : 20_000;

it(
  "bounds allocation and registration, reports edge recovery, and releases owned tunnels",
  () => {
    execFileSync("bun", [fileURLToPath(new URL("../support/publicEndpoint.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("../fixtures/cloudflared", import.meta.url)),
      timeout: tunnelSubprocessTimeoutMs,
    });
  },
  tunnelSubprocessTimeoutMs + 2_000,
);

it("proves the exact WebSocket instance through TLS without following redirects or sending credentials", () => {
  const directory = mkdtempSync(join(tmpdir(), "codexbun-public-origin-"));
  const certificate = join(directory, "cert.pem");
  const privateKey = join(directory, "key.pem");
  try {
    const { cert, key } = loopbackTestIdentity();
    writeFileSync(certificate, cert, { flag: "wx", mode: 0o600 });
    writeFileSync(privateKey, key, { flag: "wx", mode: 0o600 });
    execFileSync(
      "bun",
      [
        "--no-env-file",
        fileURLToPath(new URL("../support/publicOriginProbe.ts", import.meta.url)),
        certificate,
        privateKey,
      ],
      {
        timeout: 17000,
        env: {
          ...process.env,
          NODE_EXTRA_CA_CERTS: certificate,
          NODE_TLS_REJECT_UNAUTHORIZED: "1",
        },
      },
    );
  } finally {
    rmSync(privateKey, { force: true });
    rmSync(certificate, { force: true });
    rmdirSync(directory);
  }
}, 19000);
