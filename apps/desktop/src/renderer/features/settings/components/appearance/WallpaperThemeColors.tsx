import {
  themeColorRoles,
  type ThemeColorRole,
  type ThemeColors,
} from "@shared/app/workbenchThemeColors";

const regionalAliases: Partial<Record<ThemeColorRole, string>> = {
  "rail-hover": "workbench-sidebar-hover",
  "rail-selected": "workbench-sidebar-selected",
  "border-composer": "workbench-composer-border",
  "send-fill": "theme-send-fill",
  "send-ink": "theme-send-ink",
  "send-hover": "theme-send-hover",
  "send-pressed": "theme-send-pressed",
};

export function WallpaperThemeColors({
  colors,
  preview = false,
}: {
  colors?: ThemeColors;
  preview?: boolean;
}) {
  const rules: string[] = [];
  for (const mode of ["light", "dark"] as const) {
    const palette = colors?.[mode];
    if (!palette) continue;
    const declarations: string[] = [];
    for (const role of themeColorRoles) {
      const color = palette[role];
      if (!color || !/^#[a-f\d]{6}$/i.test(color)) continue;
      declarations.push(`--${role}:${color}`);
      const alias = regionalAliases[role];
      if (alias) declarations.push(`--${alias}:${color}`);
    }
    if (!declarations.length) continue;
    const root = mode === "dark" ? ':root[data-theme="dark"]' : ':root:not([data-theme="dark"])';
    const active = root + '[data-workbench-theme="wallpaper"]';
    const selector = preview
      ? `.workbench-theme-editor .theme-wallpaper-surface[data-preview-mode="${mode}"]`
      : `${active},${active} .shell`;
    rules.push(`${selector}{${declarations.join(";")}}`);
  }
  return rules.length ? <style>{`@media (forced-colors: none){${rules.join("")}}`}</style> : null;
}
