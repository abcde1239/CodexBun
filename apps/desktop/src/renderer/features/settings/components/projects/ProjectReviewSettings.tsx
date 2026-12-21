import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useRef, useState } from "react";
import type { ReviewSetting } from "@shared/workspace/projectReview";
import { changeReviewSetting } from "@renderer/services/conversations/projectReview";
import { useProjectReviewSettings } from "@renderer/features/threads/hooks/useProjectReviewSettings";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

function ProjectSwitches({ workspacePath }: { workspacePath: string }) {
  const [retry, setRetry] = useState(0);
  const result = useProjectReviewSettings(workspacePath, retry);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function change(setting: ReviewSetting, enabled: boolean) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await changeReviewSetting({ workspacePath, setting, enabled });
    } catch {
      setError("无法保存项目审查设置，请重试。");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  const settings = result?.settings;
  if (!settings && !result?.failed)
    return <LoadingSkeleton scene="settings-pair" label="正在读取项目审查设置" />;
  if (!settings)
    return (
      <div className="settings-center-form-row">
        <span role="status">无法读取此项目的审查设置。</span>
        {result?.failed && (
          <button
            className="settings-center-action"
            type="button"
            onClick={() => setRetry((n) => n + 1)}
          >
            重试
          </button>
        )}
      </div>
    );
  return (
    <>
      <SettingsSwitchRow
        title="启用项目代码审查"
        description="允许在当前项目中通过 /review 启动只读审查。"
        checked={settings.reviewEnabled}
        disabled={saving}
        onChange={(enabled) => void change("reviewEnabled", enabled)}
      />
      <SettingsSwitchRow
        title="启用代码导航"
        description="在此项目的变更中查找 TypeScript 和 JavaScript 符号的定义与引用。"
        checked={settings.navigationEnabled}
        disabled={saving}
        onChange={(enabled) => void change("navigationEnabled", enabled)}
      />
      {error && <Notification type="error">{error}</Notification>}
    </>
  );
}

export function ProjectReviewSettings({ workspacePath }: { workspacePath?: string }) {
  return (
    <section className="settings-center-section">
      <h3>项目代码审查</h3>
      {workspacePath ? (
        <>
          <p dir="auto">{workspacePath}</p>
          <ProjectSwitches key={workspacePath} workspacePath={workspacePath} />
        </>
      ) : (
        <p>请选择已登记的项目。</p>
      )}
    </section>
  );
}
