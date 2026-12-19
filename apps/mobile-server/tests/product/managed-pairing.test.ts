import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

describe("Android invitation", () => {
  it("lets setup detect the optional connector without starting pairing or writing a profile", () => {
    const profile = mkdtempSync(join(tmpdir(), "codexbun-installer-"));
    const entry = new URL("../../src/pairing/main.ts", import.meta.url).href;
    const name = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
    const cases: [string, string, number][] = [
      ["custom-connector", "custom-connector", 0],
      ["", name, 0],
      ["", "", 74],
      ["broken-override", name, 75],
    ];
    if (process.platform === "win32" && process.env.ProgramFiles)
      cases.push(["", join(process.env.ProgramFiles, "cloudflared", name), 0]);
    try {
      for (const [configured, installed, status] of cases) {
        const probe = spawnSync(
          "bun",
          [
            "--no-env-file",
            "-e",
            `
          Bun.which = name => name === process.env.TEST_CONNECTOR ? process.execPath : null;
          process.argv.push("--check-cloudflared");
          await import(${JSON.stringify(entry)});
        `,
          ],
          {
            env: {
              ...process.env,
              LOCALAPPDATA: profile,
              CLOUDFLARED_PATH: configured,
              TEST_CONNECTOR: installed,
            },
            timeout: 5000,
            encoding: "utf8",
          },
        );
        expect(probe.status, probe.stderr).toBe(status);
        expect(readdirSync(profile)).toEqual([]);
      }
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });
  it("manages host-only invitations locally and respects persistence across database connections", () => {
    execFileSync("bun", [fileURLToPath(new URL("../support/pairingControl.ts", import.meta.url))], {
      timeout: 5000,
    });
  });
  it("reports the actual source phone listener only to local authenticated admin", () => {
    execFileSync(
      "bun",
      [
        "--no-env-file",
        fileURLToPath(new URL("../support/localPairingOrigin.ts", import.meta.url)),
      ],
      {
        // Includes two Bun process launches on Windows, before the fixture's readiness budget.
        timeout: 15_000,
      },
    );
  }, 17_000);
});
