import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useState } from "react";
import type { WorktreeCreationSteps } from "@shared/git/localChatWorktree";
import type { EnvironmentConfig } from "@shared/settings/programming";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsSelectRow } from "@renderer/features/settings/components/controls/SettingsSelectRow";
import "./worktreeCreationOptions.css";

export function WorktreeCreationOptions({
  path,
  value,
  onChange,
  disabled,
}: {
  path: string;
  value: WorktreeCreationSteps;
  onChange: (value: WorktreeCreationSteps) => void;
  disabled: boolean;
}) {
  const [remotes, setRemotes] = useState<string[] | null>();
  const [config, setConfig] = useState<EnvironmentConfig | null>();
  useEffect(() => {
    let current = true;
    const scope = { workspacePath: path };
    const rpc = getDesktopRpc();
    void rpc
      .then(({ request }) => request.getRepositoryState(scope))
      .then(
        (result) => {
          if (current) setRemotes(result.remotes.map((remote) => remote.name));
        },
        () => {
          if (current) setRemotes(null);
        },
      );
    void rpc
      .then(({ request }) => request.getProjectEnvironment(scope))
      .then(
        (result) => {
          if (current) setConfig(result);
        },
        () => {
          if (current) setConfig(null);
        },
      );
    return () => {
      current = false;
    };
  }, [path]);
  return (
    <div className="worktree-creation-options">
      {remotes === undefined ? (
        <LoadingSkeleton scene="settings-row" label="正在读取远端" />
      ) : (
        <SettingsSelectRow
          title="创建前获取远端分支"
          description="获取所选远端的同名分支。工作树基于选定的本地提交。"
          value={value.fetchRemote ?? ""}
          disabled={disabled || !remotes?.length}
          onChange={(remote) => onChange({ ...value, fetchRemote: remote || undefined })}
          options={[
            {
              value: "",
              label: remotes === null ? "无法读取远端" : remotes.length ? "跳过获取" : "未配置远端",
            },
            ...(remotes ?? []).map((remote) => ({ value: remote, label: remote })),
          ]}
        />
      )}
      {config === undefined ? (
        <LoadingSkeleton scene="settings-row" label="正在读取环境动作" />
      ) : (
        <SettingsSelectRow
          title="创建后运行环境动作"
          description="创建后核对新工作树目录和命令，批准后执行。"
          value={value.environmentAction?.id ?? ""}
          disabled={disabled || !config?.actions.length}
          onChange={(id) =>
            onChange({
              ...value,
              environmentAction: id && config ? { id, revision: config.revision } : undefined,
            })
          }
          options={[
            {
              value: "",
              label:
                config === null
                  ? "无法读取环境动作"
                  : config.actions.length
                    ? "跳过初始化"
                    : "请先在项目环境中保存动作",
            },
            ...(config?.actions ?? []).map((action) => ({ value: action.id, label: action.name })),
          ]}
        />
      )}
    </div>
  );
}
