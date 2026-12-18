import { type ReactNode, useEffect, useState } from "react";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import type { EnvironmentDefaults } from "@shared/settings/programming";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { useFileDestination } from "../../preferences/browserPreferences";
import { projectEditorOptions } from "./projectEditorOptions";
const shells = [
  { value: "powershell", label: "PowerShell" },
  { value: "cmd", label: "命令提示符 (cmd)" },
  { value: "bash", label: "Bash" },
  { value: "wsl", label: "WSL" },
] as const;

export function DefaultEnvironmentSettings({ children }: { children?: ReactNode }) {
  const fileDestination = useFileDestination();
  const [config, setConfig] = useState<EnvironmentDefaults>();
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getDefaultEnvironment())
      .then(
        (value) => {
          if (current) {
            setConfig(value);
            setBusy(false);
          }
        },
        () => {
          if (current) {
            setMessage("无法读取默认打开方式，请重新载入。");
            setBusy(false);
          }
        },
      );
    return () => {
      current = false;
    };
  }, [attempt]);

  async function save(next: EnvironmentDefaults) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      setConfig(await (await getDesktopRpc()).request.saveDefaultEnvironment({ config: next }));
      setMessage("已保存默认打开方式。");
    } catch {
      setConfig(undefined);
      setMessage("未能保存默认打开方式。请重新载入当前配置后再修改。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-center-section">
      <div className="settings-heading-actions">
        <h3>常规</h3>
        {busy && config && <LoadingIndicator label="正在保存默认打开方式" />}
        <SettingsIconButton
          icon="refresh"
          label="重新载入默认打开方式"
          disabled={busy}
          onClick={() => {
            setConfig(undefined);
            setBusy(true);
            setMessage("");
            retry((n) => n + 1);
          }}
        />
      </div>
      {children}
      <SettingsSelectRow
        title="项目文件链接"
        description="选择从会话打开项目文件的位置。可在「环境」中为各项目指定编辑器。"
        value={fileDestination.value}
        options={[
          { value: "preview", label: "工作台文件预览" },
          { value: "editor", label: "项目编辑器" },
        ]}
        onChange={fileDestination.choose}
      />
      {fileDestination.saveError && (
        <p role="alert">当前窗口已应用文件打开偏好，无法保存到此设备。</p>
      )}
      {config && (
        <>
          <SettingsSelectRow
            title="默认文件打开位置"
            description="打开项目文件时使用。系统默认应用按 Windows 的文件关联打开常见文本文件，项目环境设置优先。"
            options={projectEditorOptions}
            disabled={busy}
            value={config.editor}
            onChange={(value) => {
              const editor = projectEditorOptions.find((option) => option.value === value);
              if (editor) void save({ ...config, editor: editor.value });
            }}
          />
          <SettingsSelectRow
            title="集成终端 Shell"
            description="新建项目终端时使用。已保存的项目环境配置优先。"
            options={shells}
            disabled={busy}
            value={config.shell}
            onChange={(value) => {
              const shell = shells.find((option) => option.value === value);
              if (shell) void save({ ...config, shell: shell.value });
            }}
          />
        </>
      )}
      {busy && !config && (
        <div role="status" aria-label="正在读取默认打开方式">
          <LoadingSkeleton scene="settings-pair" label="正在读取默认打开方式" />
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
