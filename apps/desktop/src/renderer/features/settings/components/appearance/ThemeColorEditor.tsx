import { useState } from "react";
import {
  themeColorRoles,
  type ThemeColorRole,
  type ThemeColors,
} from "@shared/app/workbenchThemeColors";
import { ThemeSpectrum } from "./ThemeSpectrum";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

const labels: Record<ThemeColorRole, string> = {
  "surface-page": "页面背景",
  "surface-sidebar": "侧面板背景",
  "surface-topbar": "顶部栏背景",
  "surface-card": "卡片背景",
  "surface-hover": "控件悬停",
  "surface-command": "命令背景",
  "surface-command-panel": "命令面板",
  "surface-row": "列表行",
  "surface-active": "活动项",
  "surface-selected": "选中项",
  "surface-icon": "图标底色",
  "surface-message-user": "用户消息气泡",
  "rail-background": "导航侧栏",
  "rail-hover": "侧栏悬停",
  "rail-selected": "侧栏选中",
  "nav-text": "导航文字",
  "nav-label": "导航标签",
  "nav-caption": "导航说明",
  "nav-emphasis": "导航强调文字",
  "input-surface": "输入框底色",
  "border-composer": "输入框描边",
  "send-fill": "发送按钮",
  "send-ink": "发送图标",
  "send-hover": "发送按钮悬停",
  "send-pressed": "发送按钮按下",
  "send-disabled-fill": "发送按钮禁用",
  "send-disabled-ink": "禁用发送图标",
  "text-primary": "主要文字",
  "text-muted": "次要文字",
  "text-selected": "选中文字",
  "text-transcript": "对话正文",
  "text-icon": "图标",
  "text-resource-mention": "资源引用",
  accent: "强调色",
  "accent-hover": "强调色悬停",
  "border-subtle": "弱分隔线",
  "border-strong": "强分隔线",
  "border-accent": "强调描边",
  "focus-ring": "键盘焦点",
  "scrollbar-thumb": "滚动条",
  "scrollbar-hover": "滚动条悬停",
  "scrollbar-active": "滚动条按下",
  "workbench-sidebar-divider": "侧栏分隔线",
  "workbench-project-list-background": "项目列表面板底色",
  "workbench-sidebar-new-thread": "新会话按钮底色",
};
const options = themeColorRoles.map((value) => ({ value, label: labels[value] }));
export function ThemeColorEditor({
  mode,
  setMode,
  colors,
  onChange,
}: {
  mode: "light" | "dark";
  setMode: (mode: "light" | "dark") => void;
  colors: ThemeColors;
  onChange: (next: ThemeColors) => void;
}) {
  const [role, setRole] = useState<ThemeColorRole>("accent");
  const [reset, setReset] = useState(0);
  function change(mode: "light" | "dark", color?: string) {
    const next = { ...colors[mode] };
    if (color) next[role] = color;
    else delete next[role];
    onChange({ ...colors, [mode]: next });
  }
  return (
    <section className="workbench-theme-colors" aria-label="主题调色盘">
      <SettingsSelectRow
        title="主题调色盘"
        description="选择要调整的颜色项。"
        value={role}
        options={options}
        onChange={(value) => setRole(value as ThemeColorRole)}
      />
      <div className="theme-spectrum-bar">
        <div role="group" aria-label="编辑配色模式" className="theme-spectrum-modes">
          {(["light", "dark"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {value === "light" ? "浅色" : "深色"}
            </button>
          ))}
        </div>
        {colors[mode]?.[role] ? (
          <button
            type="button"
            onClick={() => {
              change(mode);
              setReset((n) => n + 1);
            }}
          >
            重置此颜色
          </button>
        ) : (
          <span>随主题</span>
        )}
      </div>
      <ThemeSpectrum
        key={[mode, role, reset].join(":")}
        initialColor={colors[mode]?.[role] ?? (mode === "light" ? "#2e5389" : "#a4c3ff")}
        onChange={(hex) => change(mode, hex)}
      />
    </section>
  );
}
