import { useSettingsFocus } from "./controls/useSettingsFocus";
import { lazy, Suspense, useId, useLayoutEffect, useRef } from "react";
import { useThemePreference } from "@renderer/features/layout/hooks/useThemePreference";
import { isWindowShortcutInputIgnored } from "@renderer/features/app/utils/windowCommands";
import { useTypographyPreferences } from "../preferences/typographyPreference";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import type { SettingsPageProps } from "./SettingsPage";
import { settingsNavigation } from "../locale";
import "./storage/conversation-body-size.css";
import "./settings-center.css";

const SettingsPage = lazy(() => import("./SettingsPage"));

type SettingsCenterProps = Omit<SettingsPageProps, "titleId" | "appearance" | "typography"> & {
  onClose: () => void;
  open?: boolean;
};

export function SettingsCenter({ open = true, onClose, ...pageProps }: SettingsCenterProps) {
  // These preferences also apply to the workbench while Settings is closed.
  const appearance = useThemePreference();
  const typography = useTypographyPreferences();
  const focusRoot = useSettingsFocus(open);
  const titleId = useId();
  const loading = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // On a cold open, Escape must work before the page can focus its search or heading.
    if (open) loading.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;

  return (
    <section
      ref={focusRoot}
      className="settings-center"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.repeat ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          isWindowShortcutInputIgnored(event.nativeEvent)
        )
          return;
        event.stopPropagation();
        // Let the browser dismiss the picker without invoking the window shortcut.
        if (
          event.target instanceof Element &&
          globalThis.CSS?.supports("selector(:open)") &&
          event.target.closest("select")?.matches(":open")
        )
          return;
        event.preventDefault();
        onClose();
      }}
    >
      <Suspense
        fallback={
          <>
            <div className="settings-center-sidebar">
              <h1 id={titleId}>{settingsNavigation.title}</h1>
              <div
                ref={loading}
                tabIndex={-1}
                role="status"
                aria-label={settingsNavigation.loading}
              >
                <LoadingSkeleton scene="resource-list" label="" />
              </div>
            </div>
            <div className="settings-center-content" aria-hidden="true">
              <LoadingSkeleton scene="settings-list" label="" />
            </div>
          </>
        }
      >
        <SettingsPage
          {...pageProps}
          titleId={titleId}
          appearance={appearance}
          typography={typography}
        />
      </Suspense>
    </section>
  );
}
