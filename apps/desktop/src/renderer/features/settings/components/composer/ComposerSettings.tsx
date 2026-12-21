import { Notification } from "@renderer/features/app/components/Notification";
import { useId } from "react";
import {
  useComposerControlShortcuts,
  useMarkdownLinePreference,
  useMarkdownShortcutPreference,
} from "../../preferences/composerMarkdownPreference";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import {
  useComposerRunningSubmitPreference,
  useComposerSubmitPreference,
} from "../../preferences/composerSubmitPreference";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { isDesktop } from "@renderer/services/platform/electrobun";
import {
  reviewDeliveryOptions,
  useReviewDeliveryPreference,
} from "../../preferences/reviewDeliveryPreference";

const modes = [
  { value: "enter", label: "Enter" },
  { value: "ctrl-enter", label: "Ctrl+Enter" },
] as const;

const runningIntents = [
  { value: "steer", label: "引导当前回复" },
  { value: "queue", label: "排队发送" },
] as const;

export function ComposerSettings() {
  const controls = useComposerControlShortcuts();
  const lines = useMarkdownLinePreference();
  const shortcuts = useMarkdownShortcutPreference();
  const preference = useComposerSubmitPreference();
  const runningGroup = useId();
  const runningSubmit = useComposerRunningSubmitPreference();
  const review = useReviewDeliveryPreference();
  return (
    <section className="settings-center-section">
      <h3>发送</h3>
      <SettingsSelectRow
        title="发送快捷键"
        description="选择主聊天中的发送按键。侧聊与发送按钮不受影响。"
        value={preference.mode}
        options={modes}
        onChange={preference.choose}
      />
      <fieldset className="settings-follow-up" aria-describedby={`${runningGroup}-help`}>
        <legend>回复进行时的发送方式</legend>
        <div className="settings-follow-up-options">
          {runningIntents.map(({ value, label }) => (
            <label key={value}>
              <input
                type="radio"
                name={runningGroup}
                value={value}
                checked={runningSubmit.intent === value}
                onChange={() => runningSubmit.choose(value)}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <p id={`${runningGroup}-help`}>
          引导会把新消息交给当前回合；排队会在当前回复完成后发送。此设置同时用于发送按钮和发送快捷键。
          若当前无法引导但可以排队，会改为排队。只想换一次，可右键输入框底部工具栏，或聚焦工具栏按钮后按
          Shift+F10 选择。
        </p>
      </fieldset>
      {isDesktop && (
        <SettingsSelectRow
          title="默认审查位置"
          description="选择 /review 默认使用当前会话或单独的只读会话。"
          value={review.value}
          options={reviewDeliveryOptions}
          onChange={review.choose}
        />
      )}
      <h3>编辑辅助</h3>
      <SettingsSwitchRow
        title="Markdown 换行辅助"
        description="Shift+Enter 在行尾续写列表，或展开代码围栏。发送按键不变。"
        checked={lines.value === "on"}
        onChange={(on) => lines.choose(on ? "on" : "off")}
      />
      <SettingsSwitchRow
        title="Markdown 格式快捷键"
        description="在主聊天输入框用 Ctrl+B 加粗、Ctrl+I 斜体。无选区时，光标留在标记之间。"
        checked={shortcuts.value === "on"}
        onChange={(on) => shortcuts.choose(on ? "on" : "off")}
      />
      <SettingsSwitchRow
        title="输入框控件快捷键"
        description="在主聊天输入框按 Alt+1 定位模型与推理强度，Alt+2 定位权限，Alt+3 定位可见的停止按钮。使用主键盘数字键；按键只移动焦点，按 Enter 或空格才打开或执行。"
        checked={controls.value === "on"}
        onChange={(on) => controls.choose(on ? "on" : "off")}
      />
      {(controls.saveError ||
        lines.saveError ||
        shortcuts.saveError ||
        preference.saveError ||
        runningSubmit.saveError ||
        (isDesktop && review.saveError)) && (
        <Notification type="error">已应用到此窗口，但未能保存输入偏好。</Notification>
      )}
    </section>
  );
}
