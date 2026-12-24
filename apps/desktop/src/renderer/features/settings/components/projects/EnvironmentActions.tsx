import { useNotification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelect } from "../controls/SettingsSelect";
import { useEffect, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { projectEditorOptions } from "./projectEditorOptions";
import { OperationView } from "@renderer/features/projectTools/components/OperationView";
import type { EnvironmentConfig, Operation } from "@shared/settings/programming";
import "@renderer/features/git/components/repository-actions.css";
import "./project-environment.css";

const shellOptions = ["powershell", "cmd", "bash", "wsl"].map((value) => ({ value, label: value }));

export function EnvironmentActions({ workspacePath }: { workspacePath: string }) {
  const [config, setConfig] = useState<EnvironmentConfig>(),
    [saved, setSaved] = useState<EnvironmentConfig>(),
    [reading, setReading] = useState(true),
    [notice, notify] = useNotification(),
    [busy, setBusy] = useState(false),
    [operation, setOperation] = useState<Operation>(),
    [refresh, setRefresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const actionHeading = useRef<HTMLHeadingElement>(null);
  const dirty = config !== saved;
  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getProjectEnvironment({ workspacePath }))
      .then(
        (result) => {
          if (live) {
            setConfig(result);
            setSaved(result);
            setReading(false);
            notify();
          }
        },
        (e) => {
          if (live) {
            notify(e instanceof Error && e.message ? e.message : "无法读取环境配置，请重试。");
            setReading(false);
          }
        },
      );
    return () => {
      live = false;
    };
  }, [workspacePath, refresh, notify]);
  return (
    <section className="project-environment-actions">
      <div className="settings-heading-actions">
        <h3 ref={heading} tabIndex={-1}>
          默认打开方式与环境动作
        </h3>
        <SettingsIconButton
          disabled={busy || reading || dirty}
          onClick={() => {
            heading.current?.focus();
            notify();
            setReading(true);
            setRefresh((r) => r + 1);
          }}
          label="重新载入配置"
          icon="refresh"
        />
      </div>
      {reading && <LoadingSkeleton scene="settings-pair" label="正在读取环境配置" />}
      {notice}
      {config && (
        <fieldset disabled={busy || reading} className="environment-fields">
          <SettingsSelectRow
            title="默认编辑器"
            description="用于打开此项目的文件。系统默认应用按 Windows 的文件关联打开常见文本文件。"
            value={config.editor}
            options={projectEditorOptions}
            onChange={(value) => {
              const editor = projectEditorOptions.find((option) => option.value === value);
              if (editor) setConfig({ ...config, editor: editor.value });
            }}
          />
          <SettingsSelectRow
            title="默认 Shell"
            description="用于此项目的终端和新建环境动作。"
            value={config.shell}
            options={shellOptions}
            onChange={(shell) =>
              setConfig({ ...config, shell: shell as EnvironmentConfig["shell"] })
            }
          />
          <div className="environment-action-list">
            <div className="settings-heading-actions">
              <h4 ref={actionHeading} tabIndex={-1}>
                环境动作
              </h4>
              <button
                className="settings-center-action"
                type="button"
                disabled={config.actions.length >= 32 || busy}
                onClick={() =>
                  setConfig({
                    ...config,
                    actions: [
                      ...config.actions,
                      {
                        id: crypto.randomUUID(),
                        name: "准备环境",
                        command: "",
                        shell: config.shell,
                      },
                    ],
                  })
                }
              >
                添加环境动作
              </button>
            </div>
            <p className="environment-settings-note">
              动作在当前项目目录执行。修改后先保存，再运行；每次运行显示应用内审批。
            </p>
            {config.actions.map((action, index) => (
              <fieldset
                className="environment-action"
                key={action.id}
                aria-label={action.name.trim() || "环境动作"}
              >
                <label className="settings-text-field">
                  名称
                  <input
                    type="text"
                    className="settings-text-input"
                    value={action.name}
                    maxLength={80}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        actions: config.actions.with(index, { ...action, name: e.target.value }),
                      })
                    }
                  />
                </label>
                <label className="settings-text-field">
                  命令
                  <textarea
                    className="settings-text-editor settings-code-editor settings-editor-four-rows"
                    value={action.command}
                    maxLength={16000}
                    rows={4}
                    spellCheck={false}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        actions: config.actions.with(index, { ...action, command: e.target.value }),
                      })
                    }
                  />
                </label>
                <div className="environment-action-footer">
                  <label className="environment-action-shell">
                    Shell
                    <SettingsSelect
                      value={action.shell}
                      options={shellOptions}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          actions: config.actions.with(index, {
                            ...action,
                            shell: e.target.value as EnvironmentConfig["shell"],
                          }),
                        })
                      }
                    />
                  </label>
                  <SettingsIconButton
                    disabled={busy}
                    onClick={() => {
                      actionHeading.current?.focus();
                      setConfig({
                        ...config,
                        actions: config.actions.filter((a) => a.id !== action.id),
                      });
                    }}
                    label={`移除环境动作：${action.name || "未命名"}`}
                    icon="remove"
                  />
                </div>
                <div className="environment-action-run">
                  <button
                    className="settings-center-action"
                    type="button"
                    disabled={dirty || busy || operation?.status === "running"}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const result = await (
                          await getDesktopRpc()
                        ).request.runEnvironmentAction(
                          { workspacePath, id: action.id, revision: config.revision },
                          { maxRequestTime: 90000 },
                        );
                        if (result) setOperation(result);
                      } catch (e) {
                        notify(e instanceof Error && e.message ? e.message : "运行失败。");
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    运行已保存动作
                  </button>
                </div>
              </fieldset>
            ))}
          </div>
          {dirty && (
            <div className="environment-settings-changes">
              <p className="environment-settings-note">
                更改尚未保存。保存或取消修改后可重新载入。
              </p>
              <div className="settings-organization-actions">
                <button
                  type="button"
                  className="settings-center-action"
                  onClick={() => {
                    heading.current?.focus();
                    setConfig(saved);
                    notify();
                  }}
                >
                  撤销环境修改
                </button>
                <button
                  className="settings-center-action"
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    heading.current?.focus();
                    setBusy(true);
                    try {
                      const result = await (
                        await getDesktopRpc()
                      ).request.saveProjectEnvironment({ workspacePath, config });
                      setConfig(result);
                      setSaved(result);
                      notify("已保存环境配置。", "success");
                    } catch (e) {
                      notify(e instanceof Error && e.message ? e.message : "保存失败。");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  保存环境配置
                </button>
              </div>
            </div>
          )}
        </fieldset>
      )}
      {operation && (
        <OperationView
          key={operation.id}
          workspacePath={workspacePath}
          initial={operation}
          settled={setOperation}
        />
      )}
    </section>
  );
}
