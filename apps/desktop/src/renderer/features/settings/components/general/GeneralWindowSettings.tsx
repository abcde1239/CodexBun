import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { generalSettings } from "../../locale";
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
          if (current) setError(generalSettings.confirmCloseReadError);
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
      setError(generalSettings.confirmCloseSaveError);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SettingsSelectRow
        title={generalSettings.confirmClose}
        description={generalSettings.confirmCloseDescription}
        disabled={busy || confirm === undefined}
        options={[
          ...(confirm === undefined ? [{ value: "", label: generalSettings.pending }] : []),
          { value: "never", label: generalSettings.never },
          { value: "always", label: generalSettings.always },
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
              {generalSettings.retry}
            </button>
          )}
        </p>
      )}
      <SettingsSwitchRow
        title={generalSettings.defaultFullView}
        description={generalSettings.defaultFullViewDescription}
        checked={fullView.value === "on"}
        onChange={(enabled) => fullView.choose(enabled ? "on" : "off")}
      />
      {fullView.saveError && (
        <Notification type="error">{generalSettings.defaultFullViewSaveError}</Notification>
      )}
    </>
  );
}
