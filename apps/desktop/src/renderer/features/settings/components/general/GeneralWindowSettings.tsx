import { useEffect, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { useDefaultFullView } from "../../preferences/fullViewPreference";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

export function GeneralWindowSettings() {
  const fullView = useDefaultFullView();
  const [confirm, setConfirm] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getConfirmWindowClose())
      .then(
        (value) => {
          if (current) setConfirm(value);
        },
        () => {
          if (current) setError("无法读取窗口关闭设置。");
        },
      );
    return () => {
      current = false;
    };
  }, [attempt]);

  async function save(enabled: boolean) {
    if (busy || confirm === undefined) return;
    setBusy(true);
    setError("");
    try {
      setConfirm(await (await getDesktopRpc()).request.setConfirmWindowClose({ enabled }));
    } catch {
      setError("未能保存窗口关闭设置，请重试。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SettingsSelectRow
        title="关闭窗口前确认"
        description="使用关闭按钮、关闭窗口菜单或系统关闭快捷键时显示确认提示。"
        disabled={busy || confirm === undefined}
        options={[
          ...(confirm === undefined ? [{ value: "", label: "待读取" }] : []),
          { value: "never", label: "从不" },
          { value: "always", label: "始终" },
        ]}
        value={confirm === undefined ? "" : confirm ? "always" : "never"}
        onChange={(value) => void save(value === "always")}
      />
      {error && (
        <p className="settings-center-error" role="status">
          {error}{" "}
          {confirm === undefined && (
            <button
              type="button"
              className="settings-center-action"
              onClick={() => {
                setError("");
                retry((value) => value + 1);
              }}
            >
              重试
            </button>
          )}
        </p>
      )}
      <SettingsSwitchRow
        title="默认使用完整视图"
        description="在新聊天中以完整视图打开项目工具标签页。"
        checked={fullView.value === "on"}
        onChange={(enabled) => fullView.choose(enabled ? "on" : "off")}
      />
      {fullView.saveError && (
        <p className="settings-center-error" role="status">
          已应用到此窗口，但未能保存完整视图偏好。
        </p>
      )}
    </>
  );
}
