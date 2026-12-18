import { useLayoutEffect, useRef, type ComponentPropsWithRef, type CSSProperties } from "react";
import "./settings-select.css";

export type SettingsSelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
  icon?: string;
};

type SettingsSelectProps = Omit<
  ComponentPropsWithRef<"select">,
  "children" | "multiple" | "size"
> & {
  options: readonly SettingsSelectOption[];
};

function watchPickerDirection(control: HTMLSelectElement, onClose: () => void) {
  const view = control.ownerDocument.defaultView;
  if (
    !view ||
    !globalThis.CSS?.supports?.("selector(select:open::picker(select))") ||
    !control.matches(":open")
  )
    return;

  let frame = 0;
  const dispose = () => {
    view.cancelAnimationFrame(frame);
    view.removeEventListener("resize", schedule);
    view.removeEventListener("scroll", schedule, true);
    delete control.dataset.pickerAbove;
    onClose();
  };
  const refresh = () => {
    frame = 0;
    if (!control.matches(":open")) {
      dispose();
      return;
    }
    // The resolved position area includes the browser's chosen anchor fallback.
    const area = view
      .getComputedStyle(control, "::picker(select)")
      .getPropertyValue("position-area")
      .split(/\s+/);
    control.toggleAttribute(
      "data-picker-above",
      area.includes("start") || area.includes("block-start"),
    );
  };
  const schedule = () => {
    if (!frame) frame = view.requestAnimationFrame(refresh);
  };
  refresh();
  schedule();
  view.addEventListener("resize", schedule);
  view.addEventListener("scroll", schedule, { capture: true, passive: true });
  return dispose;
}

export function SettingsSelect({
  options,
  className,
  disabled,
  onChange,
  onFocus,
  onBlur,
  onClick,
  style,
  ...props
}: SettingsSelectProps) {
  const closePickerWatch = useRef<() => void>(undefined);
  const pendingFocus = useRef<{ control: HTMLSelectElement; waiting: boolean }>(undefined);
  const icon = options.find((option) => option.value === props.value)?.icon;

  useLayoutEffect(() => () => closePickerWatch.current?.(), []);

  useLayoutEffect(() => {
    if (disabled) closePickerWatch.current?.();
    const pending = pendingFocus.current;
    if (!pending) return;
    const { control } = pending;
    const doc = control.ownerDocument;
    if (!disabled) {
      pendingFocus.current = undefined;
      if (pending.waiting && doc.activeElement === doc.body) control.focus({ preventScroll: true });
      return;
    }

    // The browser drops focus if a save temporarily disables the selected control.
    pending.waiting = true;
    const cancel = () => {
      pendingFocus.current = undefined;
    };
    const events = ["focusin", "pointerdown", "keydown"] as const;
    for (const event of events) doc.addEventListener(event, cancel, true);
    return () => {
      for (const event of events) doc.removeEventListener(event, cancel, true);
    };
  }, [disabled]);

  const trackOpenPicker = (control: HTMLSelectElement) => {
    closePickerWatch.current ??= watchPickerDirection(control, () => {
      closePickerWatch.current = undefined;
    });
  };

  return (
    <select
      {...props}
      className={className ? `settings-select ${className}` : "settings-select"}
      disabled={disabled}
      data-icon={icon ? "" : undefined}
      style={
        icon ? ({ ...style, "--settings-select-icon": `url("${icon}")` } as CSSProperties) : style
      }
      onFocus={(event) => {
        trackOpenPicker(event.currentTarget);
        onFocus?.(event);
      }}
      onClick={(event) => {
        trackOpenPicker(event.currentTarget);
        onClick?.(event);
      }}
      onBlur={(event) => {
        const control = event.currentTarget;
        if (closePickerWatch.current) {
          queueMicrotask(() => {
            if (control.matches(":open")) return;
            closePickerWatch.current?.();
          });
        }
        onBlur?.(event);
      }}
      onChange={
        onChange &&
        ((event) => {
          const control = event.currentTarget;
          if (control.contains(control.ownerDocument.activeElement)) {
            const pending = { control, waiting: false };
            pendingFocus.current = pending;
            queueMicrotask(() => {
              if (pendingFocus.current === pending && !pending.waiting)
                pendingFocus.current = undefined;
            });
          }
          onChange(event);
        })
      }
    >
      {options.map(({ value, label, disabled, icon }) => (
        <option
          key={value}
          value={value}
          disabled={disabled}
          data-icon={icon ? "" : undefined}
          style={
            icon ? ({ "--settings-option-icon": `url("${icon}")` } as CSSProperties) : undefined
          }
        >
          {label}
        </option>
      ))}
    </select>
  );
}
