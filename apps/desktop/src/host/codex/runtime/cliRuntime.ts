import type { CliDiagnostic, ChooseCliPath } from "../../../shared/app/cliDiagnostic.ts";
import { diagnoseCodexCli } from "./cliDiagnostic.ts";
import { createCliPathSetting } from "./cliPathSetting.ts";
import { createCliUpdater } from "./cliUpdater.ts";
import { installCliPathReader } from "./launchCommand.ts";

export function createCliRuntime(
  userData: string,
  pinned: string | undefined,
  pick: () => Promise<string[]>,
  resourcesChanged: () => void = () => {},
  onNotice?: (notice: import("../../../shared/app/cliManagement.ts").CliUpdateNotice) => void,
) {
  let closed = false;
  const paths = createCliPathSetting(userData, pick);
  const updater = createCliUpdater(userData, (notice) => {
    if (!closed) onNotice?.(notice);
  });
  const selected = () => pinned || paths.read() || updater.activeBinary();
  installCliPathReader(selected);

  async function withEngineChange<T>(change: () => T | Promise<T>) {
    const before = selected();
    const result = await change();
    if (!closed && selected() !== before) resourcesChanged();
    return result;
  }

  async function backgroundCheck() {
    if (!closed && !pinned && !paths.read() && updater.read().enabled)
      await withEngineChange(() => updater.check(false));
  }
  const schedule = () => {
    void backgroundCheck().catch(() => console.warn("CodexBun CLI 自动更新检查未完成。"));
  };
  // Let the window and initial model discovery run before background maintenance.
  const initial = setTimeout(schedule, 30_000);
  const timer = setInterval(schedule, 60 * 60_000);
  initial.unref();
  timer.unref();
  return {
    selected,
    diagnose: async (): Promise<CliDiagnostic> => {
      const path = paths.read();
      const managed = !pinned && !path ? updater.activeBinary() : null;
      const result = await diagnoseCodexCli(pinned || path || managed || undefined);
      return {
        ...result,
        source: pinned
          ? "CODEXBUN_CODEX_BINARY"
          : path
            ? "CodexBun"
            : managed
              ? "CodexBun 托管"
              : "PATH",
        selection: { path, locked: Boolean(pinned) },
      };
    },
    choose: (params: ChooseCliPath) => {
      if (pinned) throw new Error("当前启动路径由宿主指定。");
      return withEngineChange(() => paths.choose(params));
    },
    readUpdate: () => updater.read(),
    setAutoUpdate: async ({ enabled }: { enabled: boolean }) => {
      if (typeof enabled !== "boolean") throw new Error("无效的自动更新设置。");
      await updater.setEnabled(enabled);
      if (enabled) await backgroundCheck();
      return updater.read();
    },
    update: () => withEngineChange(() => updater.check(true)),
    useSystem: async () => {
      const state = await withEngineChange(() => updater.useSystem());
      if (!closed) onNotice?.(null);
      return state;
    },
    pruneUnused: () => {
      const protectedPaths = [pinned, paths.read()].filter((path): path is string => !!path);
      return updater.pruneAtStartup(protectedPaths);
    },
    close() {
      closed = true;
      clearTimeout(initial);
      clearInterval(timer);
    },
  };
}
