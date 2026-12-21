import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { useSidebarUnreadBadgePreference } from "../../preferences/sidebarUnreadBadgePreference";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { useEffect, useState } from "react";
import {
  readNotificationPreferences,
  saveNotificationPreference,
} from "@renderer/services/settingsReads";
import { isDesktop } from "@renderer/services/platform/electrobun";
import type { DesktopNotificationPreferences } from "@shared/app/notifications";

export function NotificationSettings() {
  const { enabled, saveError, choose } = useSidebarUnreadBadgePreference();
  const [preferences, setPreferences] = useState<DesktopNotificationPreferences>(),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0),
    [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!isDesktop) return;
    let current = true;
    void readNotificationPreferences().then(
      (value) => {
        if (current) setPreferences(value);
      },
      () => {
        if (current) setError("通知偏好读取失败。");
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);
  function save(key: keyof DesktopNotificationPreferences, checked: boolean) {
    if (saving) return;
    setSaving(true);
    setError("");
    void saveNotificationPreference(key, checked)
      .then(setPreferences, () => setError("通知偏好保存失败。"))
      .finally(() => setSaving(false));
  }
  return (
    <section className="settings-center-section">
      {isDesktop && <h3>桌面系统通知</h3>}
      {isDesktop && !preferences && !error && (
        <LoadingSkeleton scene="settings-pair" label="正在读取通知偏好" />
      )}
      {preferences && (
        <>
          <SettingsSwitchRow
            title="启用桌面会话通知"
            description="控制电脑上的回复完成、提问和异常提醒。审批提醒可独立设置。"
            checked={preferences.enabled}
            disabled={saving}
            onChange={(value) => save("enabled", value)}
          />
          <h3>电脑与手机共用的事件</h3>
          <SettingsSwitchRow
            title="回复完成"
            description="回合完成时提醒电脑和已开启系统通知的绑定手机。"
            checked={preferences.completed}
            disabled={saving}
            onChange={(value) => save("completed", value)}
          />
          <SettingsSelectRow
            title="完成提醒时机"
            description="按产生该回合的桌面窗口是否在前台判断。"
            options={[
              { value: "always", label: "每次完成时" },
              { value: "background", label: "仅桌面窗口在后台时" },
            ]}
            value={preferences.backgroundCompletion ? "background" : "always"}
            disabled={saving || !preferences.completed}
            onChange={(value) => save("backgroundCompletion", value === "background")}
          />
          {(
            [
              ["approvals", "每次审批时通知", "命令或文件变更需要批准时提醒。"],
              ["questions", "待回答的问题", "会话提出需要你回答的问题时提醒。"],
              ["attention", "异常或中断", "回复失败、被中断或无法确认结果时提醒。"],
              ["subagents", "子代理完成", "引擎明确报告子代理完成时，按完成提醒规则发送。"],
            ] as const
          ).map(([key, title, description]) => (
            <SettingsSwitchRow
              key={key}
              title={title}
              description={description}
              checked={preferences[key]}
              disabled={saving || (key === "subagents" && !preferences.completed)}
              onChange={(value) => save(key, value)}
            />
          ))}
          <h3>通知声音</h3>
          <SettingsSwitchRow
            title="播放通知声音"
            description="手机声音由 Android 通知类别设置控制。"
            checked={preferences.sound}
            disabled={saving}
            onChange={(value) => save("sound", value)}
          />
          {/Windows/i.test(navigator.userAgent) && (
            <SettingsSelectRow
              title="桌面提示音"
              description="使用 Windows 系统声音方案。"
              options={[
                { value: "default", label: "默认通知" },
                { value: "message", label: "即时消息" },
              ]}
              value={preferences.alternateSound ? "message" : "default"}
              disabled={saving || !preferences.sound}
              onChange={(value) => save("alternateSound", value === "message")}
            />
          )}
        </>
      )}
      {error && (
        <div className="settings-center-form-row">
          <p role="alert">{error}</p>
          {!preferences && (
            <SettingsIconButton
              icon="refresh"
              label="重新读取通知偏好"
              onClick={() => {
                setError("");
                retry((value) => value + 1);
              }}
            />
          )}
        </div>
      )}
      <h3>侧栏通知</h3>
      <SettingsSwitchRow
        title="显示未读角标"
        description="关闭后只隐藏侧栏铃铛的未读角标。项目通知仍会记录并可打开查看，不影响审批或系统通知。"
        checked={enabled}
        onChange={choose}
      />
      {saveError && <Notification type="error">已应用到此窗口，但未能保存通知偏好。</Notification>}
    </section>
  );
}
