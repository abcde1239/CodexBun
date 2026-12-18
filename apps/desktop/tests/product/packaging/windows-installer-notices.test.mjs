import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { stageInstallerNotices } from "../../../scripts/windows-installer/notices.mjs";

test("Windows stages upstream notices for the pinned runtime and production dependencies", () => {
  const payload = mkdtempSync(join(tmpdir(), "codexbun-notices-"));
  try {
    const sdk = {
      objects: [
        { toolchain: "bun", platform: "linux-x64", version: "0.0.0" },
        { toolchain: "bun", platform: "windows-x64", version: "1.4.4" },
      ],
    };
    stageInstallerNotices(payload, sdk);
    const notices = readFileSync(join(payload, "Resources/app/licenses/CodexBun.txt"), "utf8");
    expect(notices).toContain(
      readFileSync(new URL("../../../../../LICENSE", import.meta.url), "utf8"),
    );
    expect(notices).toContain("Copyright (c) 2019 - 2020 kirakira");
    expect(notices).toContain("=== Bun 1.4.4 ===");
    expect(notices).toContain("JavaScriptCore");
    expect(notices).toContain("=== electrobun ");
    expect(notices).toContain("=== react ");
    expect(notices).toContain("=== scheduler ");
    expect(notices).toContain("ThirdPartyNoticeText.txt");
    expect(notices).not.toContain("=== jsdom ");
    expect(() => stageInstallerNotices(payload, { objects: [] })).toThrow("Windows Bun SDK");
  } finally {
    rmSync(payload, { recursive: true, force: true });
  }
});
