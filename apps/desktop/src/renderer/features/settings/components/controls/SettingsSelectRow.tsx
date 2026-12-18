import { useId, type ReactNode } from "react";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";

type SettingsSelectRowProps = {
  title: string;
  description?: string;
  sample?: ReactNode;
  value: string;
  options: readonly SettingsSelectOption[];
  name?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
};

export function SettingsSelectRow({
  title,
  description,
  sample,
  value,
  options,
  name,
  disabled,
  onChange,
}: SettingsSelectRowProps) {
  const id = useId();
  return (
    <label
      className="settings-center-form-row settings-select-row"
      onClick={(event) => {
        const select = event.currentTarget.control;
        if (
          !(select instanceof HTMLSelectElement) ||
          select.matches(":disabled") ||
          !(event.target instanceof Node) ||
          select.contains(event.target) ||
          !select.showPicker
        )
          return;
        try {
          select.focus({ preventScroll: true });
          select.showPicker();
          event.preventDefault();
        } catch {
          // Keep native label activation if a picker is unavailable in this context.
        }
      }}
    >
      <span>
        <strong id={`${id}-label`}>{title}</strong>
        {sample}
        {description && <span id={`${id}-description`}>{description}</span>}
      </span>
      <SettingsSelect
        name={name}
        aria-labelledby={`${id}-label`}
        aria-describedby={description ? `${id}-description` : undefined}
        value={value}
        options={options}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}
