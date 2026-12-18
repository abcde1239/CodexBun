import type { Stats } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { prepareProjectTerminal } from "@host/tools/terminal/project.ts";
import { startWindowsPty } from "@host/tools/terminal/windows.ts";

vi.mock("node:fs/promises", () => ({ realpath: vi.fn(), stat: vi.fn() }));
vi.mock("@host/tools/terminal/windows.ts", () => ({ startWindowsPty: vi.fn() }));
vi.mock("@host/platform/storage/environmentStore.ts", () => ({
  environmentStore: () => ({ read: async () => ({ shell: "powershell" }) }),
}));
const cwd = "D:\\projects\\例 & $(id); [repo]";
const pwsh = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const fallback = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const callbacks = { data: vi.fn(), end: vi.fn() };
const size = { cols: 80, rows: 24 };
const files = new Map<string, string>();

beforeEach(() => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
  vi.stubEnv("ProgramFiles", "C:\\Program Files");
  vi.stubEnv("SystemRoot", "C:\\Windows");
  vi.stubEnv("PATH", `.;;${cwd};C:\\linked;C:\\installed`);
  files.clear();
  files.set(cwd, cwd);
  files.set(fallback, fallback);
  vi.mocked(realpath).mockImplementation(async (entry) => {
    const target = files.get(String(entry));
    if (!target) throw new Error("missing");
    return target;
  });
  vi.mocked(stat).mockResolvedValue({ isFile: () => true } as Stats);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("prepared Windows PTY uses an installed executable and a literal project cwd", async () => {
  files.set(pwsh, pwsh);
  const spawn = await prepareProjectTerminal(cwd);
  expect(startWindowsPty).not.toHaveBeenCalled();
  spawn(size, callbacks);
  expect(startWindowsPty).toHaveBeenCalledExactlyOnceWith(pwsh, cwd, size, callbacks);
});

test("skips project-local PATH executables and aliases and prefers installed pwsh to system PowerShell", async () => {
  const projectExe = `${cwd}\\pwsh.exe`;
  files.set(projectExe, "C:\\other\\pwsh.exe");
  files.set("C:\\linked\\pwsh.exe", projectExe);
  const portable = "C:\\installed\\pwsh.exe";
  files.set(portable, portable);
  (await prepareProjectTerminal(cwd))(size, callbacks);
  files.delete(portable);
  (await prepareProjectTerminal(cwd))(size, callbacks);
  expect(vi.mocked(startWindowsPty).mock.calls).toEqual([
    [portable, cwd, size, callbacks],
    [fallback, cwd, size, callbacks],
  ]);
});

test("fails closed without an available shell; does not fall back to an external console", async () => {
  files.delete(fallback);
  await expect(prepareProjectTerminal(cwd)).rejects.toThrow("未找到");
  expect(startWindowsPty).not.toHaveBeenCalled();
});

test("rejects primary project PATH entries and aliases when launching in a separate source", async () => {
  const source = "E:\\additional source";
  const projectExe = `${cwd}\\pwsh.exe`;
  const installed = "C:\\installed\\pwsh.exe";
  files.set(source, source);
  files.set(projectExe, projectExe);
  files.set("C:\\linked\\pwsh.exe", projectExe);
  files.set(installed, installed);
  (await prepareProjectTerminal(source, cwd))(size, callbacks);
  expect(startWindowsPty).toHaveBeenCalledExactlyOnceWith(installed, source, size, callbacks);
});
