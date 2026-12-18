import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import type { ChooseCliPath } from "../../../shared/app/cliDiagnostic.ts";
import { acquireEnvironmentLock } from "../../platform/storage/fileLease.ts";
import { diagnoseCodexCli } from "./cliDiagnostic.ts";

export function createCliPathSetting(userData: string, pick: () => Promise<string[]>) {
  const file = join(userData, "codex-cli-path.json");
  function read(): string | null {
    try {
      const value: unknown = JSON.parse(readFileSync(file, "utf8"));
      return typeof value === "string" && isAbsolute(value) ? value : null;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
        return null;
      throw error;
    }
  }
  async function choose(params: ChooseCliPath) {
    if (
      !params ||
      !["choose", "reset"].includes(params.action) ||
      (params.expected !== null && typeof params.expected !== "string")
    )
      throw new Error("无效的路径选择。");
    const assertCurrent = () => {
      if (read() !== params.expected) throw new Error("其他窗口已更改启动路径，请重新检测。");
    };
    assertCurrent();
    let path: string | null = null;
    if (params.action === "choose") {
      const paths = await pick();
      if (!paths.length) return;
      if (paths.length !== 1 || !isAbsolute(paths[0]!))
        throw new Error("请选择一个 Codex CLI 可执行文件。");
      path = await realpath(paths[0]!);
      if (
        !(await stat(path)).isFile() ||
        (process.platform === "win32" && extname(path).toLowerCase() !== ".exe")
      )
        throw new Error("请选择原生 Codex CLI 可执行文件。");
      const probe = await diagnoseCodexCli(path);
      if (probe.status !== "ready") throw new Error(probe.detail);
    }
    const release = await acquireEnvironmentLock(file + ".lock");
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      assertCurrent();
      if (path === null) {
        if (params.expected !== null) await unlink(file);
      } else {
        await writeFile(temporary, JSON.stringify(path), { flag: "wx", mode: 0o600 });
        await rename(temporary, file);
      }
    } finally {
      await unlink(temporary).catch(() => {});
      await release();
    }
  }
  return { read, choose };
}
