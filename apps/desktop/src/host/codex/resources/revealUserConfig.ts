import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export async function revealUserConfig(
  showItemInFolder: (path: string) => void,
  codexHome = process.env.CODEX_HOME || join(homedir(), ".codex"),
): Promise<boolean> {
  if (!isAbsolute(codexHome)) throw new Error("Codex 用户配置目录须为绝对路径。");
  let path: string;
  try {
    path = join(await realpath(codexHome), "config.toml");
    if (!(await lstat(path)).isFile()) throw new Error("用户配置路径不是常规文件。");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error("无法访问 Codex 用户配置文件。");
  }
  showItemInFolder(path);
  return true;
}
