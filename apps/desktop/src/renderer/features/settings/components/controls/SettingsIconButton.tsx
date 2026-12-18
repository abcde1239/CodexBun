import type { ComponentProps } from "react";

const paths = {
  close: "M6 6l12 12M18 6 6 18",
  back: "m14.5 5-7 7 7 7",
  refresh: "M20 5v5h-5M4 19v-5h5M5.4 9a7 7 0 0 1 12-3l2.6 3M4 15l2.6 3a7 7 0 0 0 12-3",
  edit: "m15 5 4 4M4 20l4-1 12-12a2.8 2.8 0 0 0-4-4L4 15z",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  remove: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  reset: "M3 4v6h6M3.5 10a8.5 8.5 0 1 1 1 7",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
};

type Props = Omit<ComponentProps<"button">, "children" | "aria-label"> & {
  icon: keyof typeof paths;
  label: string;
};

export function SettingsIconButton({ icon, label, ...props }: Props) {
  return (
    <button
      type="button"
      className="settings-icon-button"
      aria-label={label}
      title={label}
      {...props}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={paths[icon]} />
      </svg>
    </button>
  );
}
