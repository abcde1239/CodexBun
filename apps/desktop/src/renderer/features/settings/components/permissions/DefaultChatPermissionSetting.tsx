import {
  useDefaultChatPermission,
  useReadOnlyModePreference,
} from "../../preferences/readOnlyMode";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

export function DefaultChatPermissionSetting({
  showVisibility = false,
}: {
  showVisibility?: boolean;
}) {
  const preference = useDefaultChatPermission();
  const { enabled, setEnabled, saveError } = useReadOnlyModePreference();
  return (
    <>
      <SettingsSelectRow
        title="新会话默认权限"
        description="用于新建主聊及未单独设权的侧聊。宿主不支持时，请在会话中选择。"
        value={preference.value}
        options={[
          { value: "inherit", label: "跟随宿主" },
          { value: "read-only", label: "只读" },
          { value: "request-approval", label: "请求批准" },
          { value: "auto-review", label: "帮我批准" },
        ]}
        onChange={(value) => {
          if (value === "read-only") setEnabled(true);
          preference.choose(value);
        }}
      />
      {showVisibility && (
        <SettingsSwitchRow
          title="显示只读选项"
          description="在聊天权限菜单中提供「只读」选项。"
          checked={enabled}
          onChange={setEnabled}
        />
      )}
      {(saveError || preference.saveError) && (
        <p className="settings-center-error" role="status">
          已应用到此窗口，但未能保存权限偏好。
        </p>
      )}
    </>
  );
}
