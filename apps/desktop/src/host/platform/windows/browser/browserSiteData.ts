import { randomBytes, randomUUID } from "node:crypto";
import { lstat, readFile, readdir, realpath, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

export const previewProfileName = "codexbun-web-preview";
const validProfile = /^codexbun-web-preview(?:-[0-9a-f]{12})?$/;
export function createPreviewProfiles(appData: string, userData: string, channel: string) {
  const appRoot = dirname(userData);
  if (!["dev", "canary", "stable"].includes(channel) || relative(appData, dirname(appRoot)) !== "")
    throw new Error("无法定位内置浏览器数据。");
  const directory = resolve(appRoot, channel, "WebView2", "Partitions");
  const marker = join(directory, "codexbun-active-preview.txt");
  async function checkDirectory() {
    if (relative(directory, await realpath(directory)) !== "")
      throw new Error("浏览器目录已重定向。");
  }
  async function current() {
    try {
      await checkDirectory();
      if (!(await lstat(marker)).isFile()) throw new Error("浏览器配置无效。");
      const name = await readFile(marker, "utf8");
      if (!validProfile.test(name)) throw new Error("浏览器配置无效。");
      return name;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return previewProfileName;
      throw error;
    }
  }
  async function prune(active: string) {
    let pending = false;
    try {
      await checkDirectory();
      const entries = await readdir(directory, { withFileTypes: true });
      // Another window may have rotated the marker since the caller read it.
      // Check after listing: a later rotation publishes a fresh name before
      // any preview can create that partition, so it is not in this snapshot.
      if ((await current()) !== active) return true;
      for (const entry of entries) {
        if (entry.name === active || !validProfile.test(entry.name)) continue;
        const target = join(directory, entry.name);
        if (!entry.isDirectory() || relative(target, await realpath(target)) !== "") {
          pending = true;
          continue;
        }
        try {
          await rm(target, { recursive: true });
        } catch {
          pending = true;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") pending = true;
    }
    return pending;
  }
  async function reset() {
    await mkdir(directory, { recursive: true });
    await checkDirectory();
    const next = previewProfileName + "-" + randomBytes(6).toString("hex");
    const temp = marker + "." + randomUUID();
    try {
      await writeFile(temp, next, { flag: "wx" });
      await rename(temp, marker);
    } finally {
      await rm(temp, { force: true });
    }
    return { pending: await prune(next) };
  }
  return { current, prune, reset };
}
