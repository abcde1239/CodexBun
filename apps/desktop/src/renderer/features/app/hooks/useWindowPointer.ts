import { useEffect, useEffectEvent } from "react";
import type { WindowCommands } from "../utils/windowCommands";

// Only own extra mouse buttons in the desktop shell. The browser surface has its own history.
export function useWindowPointer(desktop: boolean, warming: boolean, commands: WindowCommands) {
  const navigate = useEffectEvent((button: number) => {
    if (
      warming ||
      document.querySelector('dialog[open], [aria-modal="true"]') ||
      document.activeElement?.closest('[role="menu"], [role="listbox"]')
    )
      return;
    const command = button === 3 ? commands.goBack : commands.goForward;
    if (command && command.enabled !== false) command.run();
  });
  useEffect(() => {
    if (!desktop) return;
    function mouse(event: MouseEvent) {
      if (event.defaultPrevented || (event.button !== 3 && event.button !== 4)) return;
      event.preventDefault();
      if (
        event.type !== "mouseup" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          '[data-tool-panel="browser"], [data-tool-panel="terminal"], iframe, webview',
        )
      )
        return;
      navigate(event.button);
    }
    // Do not let a missed file drop navigate the WebView away from the workbench.
    function file(event: DragEvent) {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    }
    window.addEventListener("mousedown", mouse);
    window.addEventListener("mouseup", mouse);
    window.addEventListener("auxclick", mouse);
    window.addEventListener("dragover", file);
    window.addEventListener("drop", file);
    return () => {
      window.removeEventListener("mousedown", mouse);
      window.removeEventListener("mouseup", mouse);
      window.removeEventListener("auxclick", mouse);
      window.removeEventListener("dragover", file);
      window.removeEventListener("drop", file);
    };
  }, [desktop]);
}
