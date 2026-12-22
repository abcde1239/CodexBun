import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import {
  readFullAccessAvailability,
  setFullAccessAvailability,
} from "@renderer/services/permissions/fullAccessAvailability";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { generalSettings } from "../../locale";
import { generalPageMessages } from "../general/generalPageLocale";

export function FullAccessAvailabilitySetting() {
  const [enabled, setEnabled] = useState<boolean>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const sequence = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    async function refresh() {
      if (pending.current) return;
      const id = ++sequence.current;
      try {
        const value = await readFullAccessAvailability();
        if (sequence.current === id) {
          setEnabled(value);
          setError("");
        }
      } catch {
        if (sequence.current === id) {
          setEnabled(undefined);
          setError(generalPageMessages.fullAccessReadError);
        }
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      sequence.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [retry]);
  async function change(value: boolean) {
    if (pending.current) return;
    pending.current = true;
    sequence.current++;
    setSaving(true);
    setError("");
    try {
      setEnabled(await setFullAccessAvailability(value));
    } catch {
      setError(generalPageMessages.fullAccessSaveError);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <>
      <SettingsSwitchRow
        title={generalPageMessages.allowFullAccess}
        description={generalPageMessages.fullAccessDescription}
        checked={enabled === true}
        disabled={enabled === undefined || saving}
        onChange={(value) => void change(value)}
      />
      {error && (
        <>
          <Notification type="error">{error}</Notification>
          {enabled === undefined && (
            <button
              className="settings-center-action"
              type="button"
              onClick={() => setRetry((n) => n + 1)}
            >
              {generalSettings.retry}
            </button>
          )}
        </>
      )}
    </>
  );
}
