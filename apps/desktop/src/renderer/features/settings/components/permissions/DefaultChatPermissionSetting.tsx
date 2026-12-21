import { Notification } from "@renderer/features/app/components/Notification";
import {
  useDefaultChatPermission,
  useReadOnlyModePreference,
} from "../../preferences/readOnlyMode";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { generalPageMessages } from "../general/generalPageLocale";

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
        title={generalPageMessages.permissionTitle}
        description={generalPageMessages.permissionDescription}
        value={preference.value}
        options={[
          { value: "inherit", label: generalPageMessages.inherit },
          { value: "read-only", label: generalPageMessages.readOnly },
          { value: "request-approval", label: generalPageMessages.requestApproval },
          { value: "auto-review", label: generalPageMessages.autoReview },
        ]}
        onChange={(value) => {
          if (value === "read-only") setEnabled(true);
          preference.choose(value);
        }}
      />
      {showVisibility && (
        <SettingsSwitchRow
          title={generalPageMessages.showReadOnly}
          description={generalPageMessages.showReadOnlyDescription}
          checked={enabled}
          onChange={setEnabled}
        />
      )}
      {(saveError || preference.saveError) && (
        <Notification type="error">{generalPageMessages.permissionSaveError}</Notification>
      )}
    </>
  );
}
