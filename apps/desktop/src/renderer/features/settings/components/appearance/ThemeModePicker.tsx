import { useId } from "react";
import type { ThemePreference } from "@renderer/features/layout/hooks/useThemePreference";
import { appearanceMessages } from "./appearanceLocale";

const modes = [
  ["system", appearanceMessages.display.system],
  ["light", appearanceMessages.display.light],
  ["dark", appearanceMessages.display.dark],
] as const;

function MiniWorkbench({ dark = false }: { dark?: boolean }) {
  return (
    <span className="appearance-mode-workbench" data-dark={dark ? "" : undefined}>
      <span className="appearance-mode-window">
        <span className="appearance-mode-chat" />
        <span className="appearance-mode-composer" />
      </span>
    </span>
  );
}

export function ThemeModePicker({
  preference,
  onChange,
}: {
  preference: ThemePreference;
  onChange: (value: ThemePreference) => void;
}) {
  const group = useId();
  return (
    <div className="settings-center-form-row appearance-mode-row">
      <span>
        <strong id={group}>{appearanceMessages.display.colorTheme}</strong>
      </span>
      <div className="appearance-mode-picker" role="radiogroup" aria-labelledby={group}>
        {modes.map(([value, label]) => (
          <label key={value} data-mode={value}>
            <input
              type="radio"
              name={group}
              value={value}
              checked={preference === value}
              onChange={() => onChange(value)}
            />
            <span className="appearance-mode-card">
              <span className="appearance-mode-preview" aria-hidden="true">
                <MiniWorkbench dark={value === "dark"} />
                {value === "system" && <MiniWorkbench dark />}
              </span>
              <span className="appearance-mode-caption">
                {label}
                <span className="appearance-mode-check" aria-hidden="true" />
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
