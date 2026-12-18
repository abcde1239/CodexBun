import { mkdir, realpath, lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { transportTarget } from "./actions.ts";
import { findGit } from "./process.ts";
import {
  commandEnvironment,
  runCommand,
  installedCommand,
} from "../../platform/process/commandProcess.ts";
export async function cloneRepository(
  parent: string,
  name: string,
  input: string,
  signal: AbortSignal,
) {
  if (
    typeof name !== "string" ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(name) ||
    /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  )
    throw new Error("请输入有效的新文件夹名称。");
  const root = await realpath(parent),
    target = join(root, name),
    url = transportTarget(input);
  if (
    await lstat(target).then(
      () => true,
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return false;
        throw e;
      },
    )
  )
    throw new Error("目标文件夹已经存在，请使用新名称。");
  const git = await findGit(root);
  const ssh =
    url.startsWith("ssh:") || url.startsWith("git@")
      ? { GIT_SSH: await installedCommand(root, "ssh"), GIT_SSH_VARIANT: "ssh" }
      : {};
  signal.throwIfAborted();
  await mkdir(target);
  const result = await runCommand(
    git,
    [
      "-c",
      "core.hooksPath=NUL",
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "-c",
      "protocol.ssh.allow=always",
      "-c",
      "credential.helper=manager",
      "clone",
      "--no-recurse-submodules",
      "--",
      url,
      target,
    ],
    {
      cwd: dirname(git),
      signal,
      timeoutMs: 180000,
      env: {
        ...commandEnvironment(),
        ...ssh,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_ALLOW_PROTOCOL: "https:ssh",
      },
    },
  );
  if (result.exitCode !== 0 || signal.aborted)
    throw new Error(`克隆未完成，请检查目标目录后重试：${target}\n${result.output.slice(-2000)}`);
  return { path: await realpath(target) };
}
