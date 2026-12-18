import { useEffect, useEffectEvent } from "react";
import {
  dispatchWindowShortcut,
  isWindowShortcutInputIgnored,
  type WindowCommands,
} from "../utils/windowCommands";
import type { WindowShortcutPreference } from "@renderer/features/settings/preferences/windowShortcutPreference";

export function useWindowShortcuts(
  customChrome: boolean,
  showSettings: boolean,
  warming: boolean,
  commands: WindowCommands,
  bindings: WindowShortcutPreference["bindings"],
) {
  const dispatchShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (warming || isWindowShortcutInputIgnored(event) || document.querySelector("dialog[open]"))
      return;
    if (showSettings) {
      // Settings handles Escape within its page. A titlebar menu handles its
      // own dismissal first, before the event can bubble to this listener.
      if (
        event.key === "Escape" &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        commands.goBack?.run();
      } else {
        dispatchWindowShortcut(
          event,
          { goBack: commands.goBack, goForward: commands.goForward },
          bindings,
        );
      }
      return;
    }
    dispatchWindowShortcut(event, commands, bindings);
  });
  useEffect(() => {
    if (!customChrome && !showSettings) return;
    // Window menu owns its local focus/arrow keys; App is the only global dispatcher.
    const handleKeyDown = (event: KeyboardEvent) => dispatchShortcut(event);
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [customChrome, showSettings]);
}
