import { opendir } from "node:fs/promises";
import { dirname, join, parse } from "node:path";
import { excludeWindowsReparse, physical, readRaw } from "../../tools/git/unstage.ts";
import type { LocalPreparation } from "@shared/git/localChatWorktree.ts";

function validEnvironmentName(name: string) {
  return (
    typeof name === "string" &&
    /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,116}\.toml$/iu.test(name) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)
  );
}
async function environmentDirectory(root: string, checked: Set<string>) {
  if (process.platform === "win32" && !/^[a-z]:\\/i.test(root)) throw new Error("无效项目路径。");
  for (let path = root; ; path = dirname(path)) {
    await physical(path, "dir", checked);
    if (path === parse(path).root) break;
  }
  const path = join(root, ".codex", "environments");
  const ids: string[] = [];
  for (const directory of [dirname(path), path]) {
    const stat = await physical(directory, "dir", checked, false);
    if (!stat) return null;
    ids.push([stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs].join(":"));
  }
  await excludeWindowsReparse(checked);
  return { path, version: ids.join("/") };
}
export async function listEnvironmentFiles(root: string) {
  const directory = await environmentDirectory(root, new Set());
  const names: string[] = [];
  let scanned = 0,
    truncated = false;
  if (directory) {
    for await (const entry of await opendir(directory.path)) {
      if (++scanned > 512 || names.length >= 80) {
        truncated = true;
        break;
      }
      if (entry.isFile() && validEnvironmentName(entry.name)) names.push(entry.name);
    }
    // Discard names if either the parent or the enumerated directory changed.
    if ((await environmentDirectory(root, new Set()))?.version !== directory.version)
      throw new Error("环境目录已更改，请刷新。");
  }
  return { names: names.sort(), truncated };
}
export async function readLocalPreparation(
  root: string,
  name = "environment.toml",
): Promise<LocalPreparation> {
  if (!validEnvironmentName(name)) return { status: "unavailable" };
  const checked = new Set<string>();
  const relativePath = ".codex/environments/" + name;
  try {
    const directory = await environmentDirectory(root, checked);
    if (!directory) return { status: "missing" };
    const file = join(directory.path, name);
    const stat = await physical(file, "file", checked, false);
    if (!stat) return { status: "missing" };
    await excludeWindowsReparse(checked);
    const chunks: Buffer[] = [];
    await readRaw(file, stat, 32 * 1024, (bytes) => chunks.push(Buffer.from(bytes)));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    if (
      /(?![\t\r\n])[\p{Cc}\p{Cf}]/u.test(text) ||
      /-----BEGIN [A-Z ]*(?:PRIVATE KEY|SECRET KEY BLOCK)-----/.test(text)
    )
      return { status: "unavailable" };
    if ((await environmentDirectory(root, new Set()))?.version !== directory.version)
      return { status: "unavailable" };
    return { status: "review", relativePath, text };
  } catch {
    return { status: "unavailable" };
  }
}
