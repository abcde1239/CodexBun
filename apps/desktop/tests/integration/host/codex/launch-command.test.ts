import * as diagnostics from "@host/codex/runtime/cliDiagnostic.ts";
import { createCliPathSetting } from "@host/codex/runtime/cliPathSetting.ts";
import { diagnoseCodexCli } from "@host/codex/runtime/cliDiagnostic.ts";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { installCliPathReader, resolveCodexCommand } from "@host/codex/runtime/launchCommand.ts";

const dirs: string[] = [];
function temp() {
  const root = mkdtempSync(join(tmpdir(), "codexBun launch "));
  dirs.push(root);
  return root;
}
function file(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  return path;
}
afterEach(() => {
  installCliPathReader(undefined);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("offers installation only for a missing PATH installation", async () => {
  vi.stubEnv("PATH", temp());
  expect(await diagnoseCodexCli()).toMatchObject({
    status: "unavailable",
    missingInstallation: true,
  });
  expect(await diagnoseCodexCli("relative")).not.toHaveProperty("missingInstallation");
});

test("explicit binary wins and relative overrides are rejected", () => {
  const binary = join(temp(), "custom.exe");
  expect(resolveCodexCommand(binary, {}, "win32")).toEqual({ file: binary, prefix: [] });
  expect(() => resolveCodexCommand("custom.exe", {}, "win32")).toThrow(/absolute/);
});

test("Windows respects PATH order for a standard npm install and a native executable", () => {
  const npm = temp(),
    native = temp();
  file(join(npm, "codex.cmd"));
  const js = file(join(npm, "node_modules", "@openai", "codex", "bin", "codex.js"));
  const node = file(join(native, "node.exe")),
    exe = file(join(native, "codex.exe"));
  expect(resolveCodexCommand(undefined, { PATH: [npm, native].join(delimiter) }, "win32")).toEqual({
    file: node,
    prefix: [js],
  });
  expect(resolveCodexCommand(undefined, { PATH: [native, npm].join(delimiter) }, "win32")).toEqual({
    file: exe,
    prefix: [],
  });
});

test("missing installation reports how to select an executable", () => {
  expect(() =>
    resolveCodexCommand(undefined, { PATH: [".", temp()].join(delimiter) }, "win32"),
  ).toThrow(/CODEXBUN_CODEX_BINARY/);
});

test("Windows workers resolve the inherited Path key without changing POSIX lookup", () => {
  const dir = temp();
  const binary = file(join(dir, "codex.exe"));
  file(join(dir, "codex"));
  expect(resolveCodexCommand(undefined, { Path: dir }, "win32")).toEqual({
    file: binary,
    prefix: [],
  });
  expect(() => resolveCodexCommand(undefined, { Path: dir }, "linux")).toThrow(/not found/);
});

test("CLI diagnostics distinguish invalid overrides, failed launches, and unrelated version output", async () => {
  expect(await diagnoseCodexCli("relative")).toMatchObject({
    status: "unavailable",
    source: "CODEXBUN_CODEX_BINARY",
    detail: expect.stringContaining("绝对路径"),
  });
  const missing = join(temp(), "absent.exe");
  expect(await diagnoseCodexCli(missing)).toMatchObject({ status: "unavailable", path: missing });
  expect(await diagnoseCodexCli(process.execPath)).toMatchObject({
    status: "unavailable",
    detail: expect.stringContaining("版本"),
  });
});

test("a validated native selection survives reopening and a concurrent picker cannot overwrite it", async () => {
  const dir = temp();
  const binary = file(join(dir, "fixture.exe"));
  const pick = vi.fn<() => Promise<string[]>>().mockResolvedValue([]);
  const setting = createCliPathSetting(dir, pick);
  await setting.choose({ action: "choose", expected: null });
  expect(setting.read()).toBeNull();
  const probe = vi.spyOn(diagnostics, "diagnoseCodexCli").mockResolvedValue({
    status: "ready",
    source: "PATH",
    path: binary,
    version: "0.172.0",
  });
  let select!: (paths: string[]) => void;
  pick.mockImplementationOnce(
    () =>
      new Promise((done) => {
        select = done;
      }),
  );
  const earlier = setting.choose({ action: "choose", expected: null });
  pick.mockResolvedValueOnce([binary]);
  await setting.choose({ action: "choose", expected: null });
  select([binary]);
  await expect(earlier).rejects.toThrow("其他窗口");
  const reopened = createCliPathSetting(dir, pick);
  installCliPathReader(reopened.read);
  expect(resolveCodexCommand().file).toBe(reopened.read());
  expect(resolveCodexCommand(process.execPath).file).toBe(process.execPath);
  expect(probe).toHaveBeenCalledTimes(2);
  probe.mockResolvedValue({ status: "unavailable", source: "PATH", detail: "版本无效" });
  pick.mockResolvedValueOnce([binary]);
  await expect(setting.choose({ action: "choose", expected: reopened.read() })).rejects.toThrow(
    "版本无效",
  );
  expect(reopened.read()).not.toBeNull();
  await setting.choose({ action: "reset", expected: reopened.read() });
  expect(reopened.read()).toBeNull();
});
