import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, realpath } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { acquireEnvironmentLock } from "../../storage/fileLease.ts";
import {
  acquireFreshChromeLease,
  createFreshChromeProfile,
  scheduleFreshChromeProfileSweep,
} from "./chromeSurfaceProfile.ts";

type ChromeSessionOptions = {
  headed: boolean;
  sessionId: string;
  profile?: "fresh" | "saved";
};

type Slot = { mode: "login" | "task"; closing?: Promise<void> };
const slots = new Map<string, Slot>();

async function chromeExecutable() {
  for (const root of [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA,
  ]) {
    if (!root || !win32.isAbsolute(root)) continue;
    const path = join(root, "Google/Chrome/Application/chrome.exe");
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      return path;
  }
  throw new Error("未找到 Google Chrome。");
}

async function ensureUnredirected(path: string, allowMissing = false) {
  const actual = await realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (allowMissing && error.code === "ENOENT") return path;
    throw error;
  });
  if (actual.toLowerCase() !== path.toLowerCase())
    throw new Error("专用 Chrome 配置目录不可重定向。");
}

async function ensureDirectory(path: string) {
  await mkdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  await ensureUnredirected(path);
  return path;
}

function chromeEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "SystemRoot",
    "WINDIR",
    "SystemDrive",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramData",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export async function launchChrome(
  mode: "login" | "task",
  signal?: AbortSignal,
  session?: ChromeSessionOptions,
) {
  signal?.throwIfAborted();
  const local = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !local || !win32.isAbsolute(local))
    throw new Error("需要 Windows Chrome。");
  const saved = mode === "login" || session?.profile === "saved";
  const headed = mode === "login" || session?.headed === true;
  const key = saved
    ? "saved"
    : createHash("sha256")
        .update(session?.sessionId ?? randomUUID())
        .digest("hex");
  const closing = slots.get(key)?.closing;
  if (closing) await closing;
  signal?.throwIfAborted();
  const previous = slots.get(key);
  if (previous?.mode === "login") throw new Error("请先关闭专用 Chrome 登录窗口，再运行任务。");
  if (previous) throw new Error("专用 Chrome 正在执行任务。");
  const slot: Slot = { mode };
  slots.set(key, slot);

  let release: (() => Promise<void>) | undefined;
  let removeProfile: (() => Promise<void>) | undefined;
  let exited: Promise<void> | undefined;
  async function cleanup() {
    try {
      await removeProfile?.();
    } catch {
      console.warn("无法清理专用 Chrome 临时资料目录。");
    } finally {
      try {
        await release?.();
      } finally {
        slots.delete(key);
      }
    }
  }
  try {
    const executable = await chromeExecutable();
    const root = await ensureDirectory(join(await realpath(local), "CodexBun"));
    const profileRoot = saved
      ? root
      : await ensureDirectory(join(root, "ChromeAutomationSessions"));
    const lockPath = join(profileRoot, "ChromeAutomation.lock");
    if (saved) await ensureUnredirected(lockPath, true);
    release = await (
      saved ? acquireEnvironmentLock(lockPath) : acquireFreshChromeLease(profileRoot, key)
    ).catch(() => {
      throw new Error("专用 Chrome 已在使用，请先结束任务或关闭登录窗口。");
    });
    signal?.throwIfAborted();
    const fresh = saved ? undefined : await createFreshChromeProfile(profileRoot, key);
    const profile =
      fresh?.profile ?? (await ensureDirectory(join(profileRoot, "ChromeAutomation")));
    removeProfile = fresh?.remove;
    await ensureUnredirected(join(profile, "Default"), true);
    const flags = [
      "--user-data-dir=" + profile,
      "--profile-directory=Default",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-extensions",
      "--disable-background-mode",
      ...(headed ? ["--new-window"] : ["--headless=new"]),
    ];
    if (mode === "task")
      flags.push(
        "--force-device-scale-factor=1",
        "--window-size=1080,800",
        "--remote-debugging-pipe",
        "--disable-background-networking",
      );
    signal?.throwIfAborted();
    const child = spawn(executable, [...flags, "about:blank"], {
      cwd: dirname(executable),
      env: chromeEnvironment(),
      windowsHide: !headed,
      stdio: mode === "login" ? "ignore" : ["ignore", "ignore", "ignore", "pipe", "pipe"],
    });
    // Keep the lease until Chrome's pipes close and its temporary files have been removed.
    const done = new Promise<void>((resolve) => child.once("close", () => resolve()))
      .then(cleanup)
      .catch(() => console.warn("无法释放专用 Chrome 会话。"));
    exited = done;
    const markClosing = () => {
      slot.closing = done;
    };
    child.once("error", markClosing);
    child.once("exit", markClosing);
    await once(child, "spawn");
    if (fresh) scheduleFreshChromeProfileSweep(profileRoot);
    return { child, exited: done, markClosing };
  } catch (error) {
    if (exited) await exited;
    else await cleanup();
    throw error;
  }
}

export async function openChromeLoginWindow(): Promise<void> {
  const { child } = await launchChrome("login");
  child.unref();
}
