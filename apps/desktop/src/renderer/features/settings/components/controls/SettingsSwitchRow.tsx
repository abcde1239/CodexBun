import { useId, type ReactNode } from "react";

type SettingsSwitchRowProps = {
  title: string;
  description?: string;
  leading?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
};

export function SettingsSwitchRow({
  title,
  description,
  leading,
  checked,
  disabled,
  onChange,
}: SettingsSwitchRowProps) {
  const id = useId();
  return (
    <label className="settings-center-form-row settings-center-switch-row" htmlFor={id}>
      <span>
        {leading}
        <strong id={`${id}-label`}>{title}</strong>
        {description && <span id={`${id}-description`}>{description}</span>}
      </span>
      <span className="settings-center-switch">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-labelledby={`${id}-label`}
          aria-describedby={description ? `${id}-description` : undefined}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span className="settings-center-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
}
