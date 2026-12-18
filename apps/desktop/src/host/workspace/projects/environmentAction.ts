import type { EnvironmentConfig } from "@shared/settings/programming.ts";
import type { WorktreeCreationSteps } from "@shared/git/localChatWorktree.ts";
import {
  commandEnvironment,
  installedCommand,
  runCommand,
} from "../../platform/process/commandProcess.ts";

export async function prepareEnvironmentAction(
  read: (path: string) => Promise<EnvironmentConfig>,
  source: string,
  cwd: string,
  selection: NonNullable<WorktreeCreationSteps["environmentAction"]>,
) {
  async function selected() {
    const config = await read(source);
    if (config.revision !== selection.revision) throw new Error("环境配置已变化，请重新载入。");
    const action = config.actions.find((item) => item.id === selection.id);
    if (!action) throw new Error("找不到环境动作。");
    return action;
  }
  const action = await selected();
  const { shell, command } = action;
  const executable = await installedCommand(cwd, shell);
  if (cwd !== source && (await installedCommand(source, shell)) !== executable)
    throw new Error("无法验证运行环境动作的 Shell。");
  const bashArgs = cwd === source ? ["-lc", command] : ["--noprofile", "--norc", "-c", command];
  const args =
    shell === "powershell"
      ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]
      : shell === "cmd"
        ? ["/d", "/s", "/c", command]
        : shell === "wsl"
          ? ["--cd", cwd, "--exec", "bash", ...bashArgs]
          : bashArgs;
  const details = `Shell：${shell}\n${command}`;
  if (cwd.length + details.length > 1000 || details.split("\n").length > 16)
    throw new Error("命令过长，无法完整显示应用内审批。");
  return {
    title: `运行环境动作：${action.name}`,
    details,
    async verify() {
      const current = await selected();
      if (current.command !== command || current.shell !== shell || current.name !== action.name)
        throw new Error("环境动作已变化，请重新确认。");
    },
    execute(this: void, signal: AbortSignal, output?: (text: string) => void) {
      return runCommand(executable, args, { cwd, signal, output, env: commandEnvironment() });
    },
  };
}
