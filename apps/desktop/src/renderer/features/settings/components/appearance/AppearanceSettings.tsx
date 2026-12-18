import type { useThemePreference } from "@renderer/features/layout/hooks/useThemePreference";
import {
  codeFontOptions,
  codeFontSizeOptions,
  conversationBodySizeOptions,
  uiFontOptions,
  type useTypographyPreferences,
} from "../../preferences/typographyPreference";
import { motionOptions, useMotionPreference } from "../../preferences/motionPreference";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { ThemeModePicker } from "./ThemeModePicker";
import { WorkbenchThemeSetting } from "./WorkbenchThemeSetting";
import "./appearance-settings.css";

export function AppearanceSettings({
  appearance,
  typography,
}: {
  appearance: ReturnType<typeof useThemePreference>;
  typography: ReturnType<typeof useTypographyPreferences>;
}) {
  const motion = useMotionPreference();
  const { ui, code, bodySize, codeSize, reduceTransparency } = typography;

  return (
    <div className="appearance-page">
      <section className="settings-center-section appearance-section">
        <h3>显示</h3>
        <ThemeModePicker preference={appearance.preference} onChange={appearance.choose} />
        {appearance.saveError && (
          <p className="settings-center-error" role="status">
            已应用到此窗口，但未能保存外观偏好。
          </p>
        )}
        <SettingsSwitchRow
          title="降低透明度"
          description="使用实色卡片和输入框，关闭主题的半透明效果。"
          checked={reduceTransparency.value === "on"}
          onChange={(checked) => reduceTransparency.choose(checked ? "on" : "off")}
        />
        <SettingsSelectRow
          title="界面动效"
          description="控制侧栏和面板过渡、工具卡片展开及运行指示动画。"
          value={motion.value}
          options={motionOptions}
          onChange={motion.choose}
        />
        {(reduceTransparency.saveError || motion.saveError) && (
          <p className="settings-center-error" role="status">
            已应用到此窗口，但未能保存显示偏好。
          </p>
        )}
      </section>
      <section className="settings-center-section appearance-section">
        <h3>字体</h3>
        <SettingsSelectRow
          title="界面字体"
          sample={
            <span className="appearance-font-ui" aria-hidden="true">
              工作台 · Aa
            </span>
          }
          value={ui.value}
          options={uiFontOptions}
          onChange={ui.choose}
        />
        <SettingsSelectRow
          title="对话正文字号"
          description="用于主聊天的消息正文。"
          sample={
            <span className="appearance-font-body" aria-hidden="true">
              准备好开始一段新对话。
            </span>
          }
          value={bodySize.value}
          options={conversationBodySizeOptions}
          onChange={bodySize.choose}
        />
        <SettingsSelectRow
          title="代码字体"
          sample={
            <span className="appearance-font-code" aria-hidden="true">
              const theme = "system";
            </span>
          }
          value={code.value}
          options={codeFontOptions}
          onChange={code.choose}
        />
        <SettingsSelectRow
          title="代码字号"
          sample={
            <span className="appearance-font-code" aria-hidden="true">
              0123456789 · Aa
            </span>
          }
          value={codeSize.value}
          options={codeFontSizeOptions}
          onChange={codeSize.choose}
        />
        {(ui.saveError || code.saveError || codeSize.saveError || bodySize.saveError) && (
          <p className="settings-center-error" role="status">
            已应用到此窗口，但未能保存字体偏好。
          </p>
        )}
      </section>
      <WorkbenchThemeSetting />
    </div>
  );
}
