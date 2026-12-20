import { useState } from "react";
import {
  themeColorRoles,
  type ThemeColorRole,
  type ThemeColors,
} from "@shared/app/workbenchThemeColors";
import { ThemeSpectrum } from "./ThemeSpectrum";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { appearanceMessages } from "./appearanceLocale";

const labels: Record<ThemeColorRole, string> = appearanceMessages.roles;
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
    <section className="workbench-theme-colors" aria-label={appearanceMessages.palette.title}>
      <SettingsSelectRow
        title={appearanceMessages.palette.title}
        description={appearanceMessages.palette.description}
        value={role}
        options={options}
        onChange={(value) => setRole(value as ThemeColorRole)}
      />
      <div className="theme-spectrum-bar">
        <div
          role="group"
          aria-label={appearanceMessages.palette.mode}
          className="theme-spectrum-modes"
        >
          {(["light", "dark"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {value === "light"
                ? appearanceMessages.display.light
                : appearanceMessages.display.dark}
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
            {appearanceMessages.palette.reset}
          </button>
        ) : (
          <span>{appearanceMessages.palette.inherit}</span>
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
