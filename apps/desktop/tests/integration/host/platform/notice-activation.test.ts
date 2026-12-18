import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vite-plus/test";
import {
  noticeActivationId,
  takeNoticeActivation,
} from "@host/platform/windows/noticeActivation.ts";
test("notification links carry exactly one opaque ID without project or executable authority", () => {
  const id = "12345678-1234-1234-1234-123456789abc";
  expect(noticeActivationId(`codexbun-notice://notice/${id}`)).toBe(id);
  for (const uri of [
    `codexbun-notice://notice/${id}?path=C:/other`,
    `codexbun-notice://notice/${id}/`,
    `codexbun-notice://notice/${id}#fragment`,
    "https://example.test",
    `codexbun-notice://decision/${id}/${id}`,
    "codexbun-notice://notice/../../exe",
    `codexbun-notice://notice/${id}\n`,
  ])
    expect(noticeActivationId(uri)).toBeNull();
});

test.runIf(process.platform === "win32")(
  "the small installed notification helper accepts one canonical link and starts the adjacent launcher",
  () => {
    const root = mkdtempSync(join(tmpdir(), "CodexBun notice "));
    const helper = join(root, "Resources", "app", "notification-activate.exe");
    const local = join(root, "local profile");
    const env = { ...process.env, LOCALAPPDATA: local };
    const id = "12345678-1234-1234-1234-123456789abc";
    const uri = "codexbun-notice://notice/" + id;
    const run = (...args: string[]) => spawnSync(helper, args, { env, windowsHide: true }).status;
    try {
      const build = fileURLToPath(
        new URL("../../../../scripts/notification/build-notification.mjs", import.meta.url),
      );
      execFileSync(process.execPath, [build, helper]);
      expect(statSync(helper).size).toBeLessThan(64 * 1024);
      for (const args of [
        [],
        [uri, "extra"],
        [uri + "?path=test"],
        [uri + "\n"],
        [uri.toUpperCase()],
      ])
        expect(run(...args)).toBe(1);
      expect(existsSync(local)).toBe(false);
      expect(run(uri)).toBe(1); // No launcher at the installed path yet.
      vi.stubEnv("LOCALAPPDATA", local);
      expect(takeNoticeActivation()).toBe(id);
      const bin = join(root, "bin");
      mkdirSync(bin);
      copyFileSync(
        join(process.env.SystemRoot!, "System32", "whoami.exe"),
        join(bin, "launcher.exe"),
      );
      expect(run(uri)).toBe(0);
      expect(takeNoticeActivation()).toBe(id);
      expect(takeNoticeActivation()).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);
