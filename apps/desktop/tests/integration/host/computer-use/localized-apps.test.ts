import { afterEach, expect, test, vi } from "vite-plus/test";
import { findLocalizedNativeApp } from "@host/platform/windows/cua/localizedApps.ts";

const execute = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  execFile: Object.assign(() => {}, { [Symbol.for("nodejs.util.promisify.custom")]: execute }),
}));

afterEach(() => {
  execute.mockReset();
  vi.unstubAllEnvs();
});

test.runIf(process.platform === "win32")(
  "only explicit negative registration evidence is not_found",
  async () => {
    vi.stubEnv("SystemRoot", "C:\\Windows");
    const lookup = () => findLocalizedNativeApp("计算器", new AbortController().signal);
    execute.mockResolvedValueOnce({ stdout: '{"status":"not_found"}' });
    await expect(lookup()).resolves.toEqual({ status: "not_found" });
    for (const stdout of ["", '{"status":"unavailable"}', '{"status":"found","aumid":"invalid"}']) {
      execute.mockResolvedValueOnce({ stdout });
      await expect(lookup()).resolves.toEqual({ status: "unavailable" });
    }
    execute.mockRejectedValueOnce(new Error("PowerShell exit failure"));
    await expect(lookup()).resolves.toEqual({ status: "unavailable" });
    execute.mockRejectedValueOnce(new DOMException("PowerShell probe timed out", "AbortError"));
    await expect(lookup()).resolves.toEqual({ status: "unavailable" });
  },
);
