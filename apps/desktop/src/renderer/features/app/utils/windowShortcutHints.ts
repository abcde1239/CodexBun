import { createContext, useContext, type RefObject } from "react";
import {
  getWindowAriaShortcuts,
  getWindowShortcutLabel,
  type WindowCommandId,
  type WindowShortcutBindings,
} from "./windowCommands";

export const WindowShortcutHints = createContext<
  | { bindings?: WindowShortcutBindings; activityButton: RefObject<HTMLButtonElement | null> }
  | undefined
>(undefined);
export function useWindowCommandHint(command: WindowCommandId) {
  const bindings = useContext(WindowShortcutHints)?.bindings;
  return {
    "aria-keyshortcuts": bindings ? getWindowAriaShortcuts(command, bindings) : undefined,
    "data-hover-key": bindings ? getWindowShortcutLabel(command, bindings) : undefined,
  };
}
