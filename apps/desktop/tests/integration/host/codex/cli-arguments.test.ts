import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createCliRuntime } from "@host/codex/runtime/cliRuntime.ts";
import * as launchCommand from "@host/codex/runtime/launchCommand.ts";

test("new app servers ignore the retired settings file and still receive supported overrides", async () => {
  const dir = mkdtempSync(join(tmpdir(), "CodexBun legacy CLI arguments "));
  const peer = fileURLToPath(new URL("../../../fixtures/cliArgumentPeer.mjs", import.meta.url));
  const settings = join(dir, "codex-cli-arguments.json");
  const saved = JSON.stringify(["-c", "model_context_window=200000", "--strict-config"]);
  writeFileSync(settings, saved);
  const runtime = createCliRuntime(dir, undefined, async () => []);
  const launch = vi.spyOn(launchCommand, "resolveCodexCommand").mockReturnValue({
    file: process.execPath,
    prefix: [peer],
  });
  try {
    await expect(
      openAppServer({
        workspace: dir,
        engineOverrides: { native_memory: "off" },
        onNotification() {},
        onDisconnect() {},
      }),
    ).rejects.toThrow("未确认禁用记忆");
    const server = await openAppServer({
      workspace: dir,
      engineOverrides: { model_verbosity: "low" },
      onNotification() {},
      onDisconnect() {},
    });
    try {
      const config = await server.request("config/read", { cwd: dir, includeLayers: false });
      expect(config?.data).toEqual(["-c", 'model_verbosity="low"', "app-server"]);
      expect(readFileSync(settings, "utf8")).toBe(saved);
    } finally {
      await server.close();
    }
  } finally {
    runtime.close();
    launch.mockRestore();
    launchCommand.installCliPathReader(undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});
