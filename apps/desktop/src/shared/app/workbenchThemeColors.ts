// Portable theme files can set paint tokens only. Dimensions and selectors are
// owned by the renderer and never read from the manifest.
export const themeColorRoles = [
  "surface-page",
  "surface-sidebar",
  "surface-topbar",
  "surface-card",
  "surface-hover",
  "surface-command",
  "surface-command-panel",
  "surface-row",
  "surface-active",
  "surface-selected",
  "surface-icon",
  "surface-message-user",
  "rail-background",
  "rail-hover",
  "rail-selected",
  "nav-text",
  "nav-label",
  "nav-caption",
  "nav-emphasis",
  "input-surface",
  "border-composer",
  "send-fill",
  "send-ink",
  "send-hover",
  "send-pressed",
  "send-disabled-fill",
  "send-disabled-ink",
  "text-primary",
  "text-muted",
  "text-selected",
  "text-transcript",
  "text-icon",
  "text-resource-mention",
  "accent",
  "accent-hover",
  "border-subtle",
  "border-strong",
  "border-accent",
  "focus-ring",
  "scrollbar-thumb",
  "scrollbar-hover",
  "scrollbar-active",
  "workbench-sidebar-divider",
  "workbench-project-list-background",
  "workbench-sidebar-new-thread",
] as const;

export type ThemeColorRole = (typeof themeColorRoles)[number];
export type ThemeColors = Partial<
  Record<"light" | "dark", Partial<Record<ThemeColorRole, string>>>
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseThemeColors(value: unknown): ThemeColors {
  if (value === undefined) return {};
  if (!isRecord(value)) throw Error("主题配色表无效。");
  const result: ThemeColors = {};
  for (const [mode, entries] of Object.entries(value)) {
    if ((mode !== "light" && mode !== "dark") || !isRecord(entries))
      throw Error("主题配色仅支持浅色和深色。");
    const colors: Partial<Record<ThemeColorRole, string>> = {};
    for (const [role, color] of Object.entries(entries)) {
      if (
        !themeColorRoles.includes(role as ThemeColorRole) ||
        typeof color !== "string" ||
        !/^#[a-f\d]{6}$/i.test(color)
      )
        throw Error("主题配色仅接受支持的颜色项和六位十六进制色值。");
      colors[role as ThemeColorRole] = color;
    }
    result[mode] = colors;
  }
  return result;
}
