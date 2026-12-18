import { useEffect, useRef, useState } from "react";
import {
  readFullAccessAvailability,
  setFullAccessAvailability,
} from "@renderer/services/permissions/fullAccessAvailability";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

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
          setError("无法读取完全访问设置。");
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
      setError("无法保存完全访问设置，请重试。");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <>
      <SettingsSwitchRow
        title="允许完全访问"
        description="允许桌面及已授权的手机在项目主聊中选择完全访问。该模式可读写当前用户的文件并访问网络。"
        checked={enabled === true}
        disabled={enabled === undefined || saving}
        onChange={(value) => void change(value)}
      />
      {error && (
        <p className="settings-center-error" role="status">
          {error}{" "}
          {enabled === undefined && (
            <button
              className="settings-center-action"
              type="button"
              onClick={() => setRetry((n) => n + 1)}
            >
              重试
            </button>
          )}
        </p>
      )}
    </>
  );
}
