import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it("stages only Firebase client resources for the companion package", () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-firebase-test-"));
  const source = join(root, "input.json");
  const resources = join(root, "resources");
  const script = fileURLToPath(
    new URL("../../scripts/firebase-client-resources.mjs", import.meta.url),
  );
  const run = (fixture) => {
    writeFileSync(source, JSON.stringify(fixture));
    return spawnSync(process.execPath, [script, source, resources], { encoding: "utf8" });
  };
  const config = {
    project_info: { project_id: "fixture-project", project_number: "123456" },
    client: [
      {
        client_info: {
          android_client_info: { package_name: "dev.codexbun.companion" },
          mobilesdk_app_id: "1:123456:android:abcd1234",
        },
        api_key: [{ current_key: "AIza" + "a".repeat(35) }],
      },
    ],
    unused: "irrelevant-marker",
  };
  try {
    const rejected = run({
      ...config,
      private_key: "fixture-private-marker",
      type: "service_account",
    });
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).not.toContain("fixture-private-marker");
    expect(run(config).status).toBe(0);
    const xml = readFileSync(join(resources, "values/codexbun-firebase.xml"), "utf8");
    expect(xml).toContain(
      '<string name="google_app_id" translatable="false">1:123456:android:abcd1234',
    );
    expect(xml).toContain('<string name="gcm_defaultSenderId" translatable="false">123456');
    expect(xml).toContain('<string name="project_id" translatable="false">fixture-project');
    expect(xml).not.toContain("irrelevant-marker");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
