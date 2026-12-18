import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createCliRuntime } from "@host/codex/runtime/cliRuntime.ts";
import { installCliPathReader, resolveCodexCommand } from "@host/codex/runtime/launchCommand.ts";

const updater = vi.hoisted(() => ({
  enabled: false,
  path: null as string | null,
  check: vi.fn(),
}));
vi.mock("@host/codex/runtime/cliUpdater.ts", () => ({
  createCliUpdater: () => ({
    activeBinary: () => updater.path,
    read: () => ({ enabled: updater.enabled }),
    check: updater.check,
    setEnabled: (value: boolean) => {
      updater.enabled = value;
    },
  }),
}));
vi.mock("@host/codex/runtime/cliDiagnostic.ts", () => ({
  diagnoseCodexCli: (path?: string) => ({ status: "ready", version: "0.172.0", path }),
}));
let root: string;
let runtime: ReturnType<typeof createCliRuntime>;
beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(join(tmpdir(), "codexbun-cli-runtime-"));
});
function open(pinned?: string) {
  return (runtime = createCliRuntime(root, pinned, async () => []));
}
afterEach(() => {
  runtime.close();
  installCliPathReader(undefined);
  vi.useRealTimers();
  updater.enabled = false;
  updater.path = null;
  updater.check.mockReset();
  rmSync(root, { recursive: true, force: true });
});

test("diagnostics and new connections follow the same path across adoption and custom overrides", async () => {
  const runtime = open();
  expect((await runtime.diagnose()).source).toBe("PATH");
  updater.path = join(root, "managed.exe");
  expect(resolveCodexCommand().file).toBe(updater.path);
  expect(await runtime.diagnose()).toMatchObject({ source: "CodexBun 托管", path: updater.path });
  const selected = join(root, "selected.exe");
  writeFileSync(join(root, "codex-cli-path.json"), JSON.stringify(selected));
  expect(resolveCodexCommand().file).toBe(selected);
  expect(await runtime.diagnose()).toMatchObject({ source: "CodexBun", path: selected });
  await runtime.choose({ action: "reset", expected: selected });
  expect(resolveCodexCommand().file).toBe(updater.path);
});

test("desktop startup and tray maintenance respect the preference and explicit path", async () => {
  const runtime = open();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(updater.check).not.toHaveBeenCalled();
  await runtime.setAutoUpdate({ enabled: true });
  expect(updater.check).toHaveBeenCalledWith(false);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(updater.check).toHaveBeenCalledTimes(2);
  writeFileSync(join(root, "codex-cli-path.json"), JSON.stringify(join(root, "custom.exe")));
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(updater.check).toHaveBeenCalledTimes(2);
  await runtime.update();
  expect(updater.check).toHaveBeenLastCalledWith(true);
  runtime.close();
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(updater.check).toHaveBeenCalledTimes(3);
});

test("an externally pinned executable keeps precedence even after adopting a private copy", async () => {
  const runtime = open(process.execPath);
  updater.path = join(root, "managed.exe");
  await runtime.setAutoUpdate({ enabled: true });
  expect(updater.check).not.toHaveBeenCalled();
  expect(resolveCodexCommand().file).toBe(process.execPath);
  expect(await runtime.diagnose()).toMatchObject({
    source: "CODEXBUN_CODEX_BINARY",
    selection: { locked: true },
  });
});
