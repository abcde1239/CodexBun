import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it("pairs over a pinned TLS leaf and expires the isolated LAN service", async () => {
  const { code, stdout, stderr } = await new Promise<{
    code: number | string | null | undefined;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    execFile(
      "bun",
      [
        "--no-env-file",
        fileURLToPath(new URL("../support/lanPairing.ts", import.meta.url)),
        "--desktop-managed",
      ],
      { timeout: 10000 },
      (err, stdout, stderr) => resolve({ code: err?.code, stdout, stderr }),
    );
  });
  expect(code, stderr).toBe(76);
  expect(stdout).toContain("LAN_PAIRING_AND_EXPIRY_VERIFIED");
}, 12000);
