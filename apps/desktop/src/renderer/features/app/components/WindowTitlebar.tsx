import { useRef, useState } from "react";
import {
  closeWindow,
  minimizeWindow,
  toggleMaximizeWindow,
} from "@renderer/services/platform/windowChrome";

import { ApplicationMenu } from "./menus/ApplicationMenu";
import {
  defaultWindowShortcutBindings,
  getWindowAriaShortcuts,
  getWindowShortcutLabel,
  windowCommandLabels,
  type WindowCommands,
  type WindowShortcutBindings,
} from "../utils/windowCommands";

// CodexMonitor dd61b9a: MainTopbar, SidebarToggleControls and WindowCaptionControls.
// Electrobun's preload replaces useWindowDrag: only the empty sibling is a drag target.
export function WindowTitlebar({
  commands = {},
  shortcutBindings = defaultWindowShortcutBindings,
  sidebarToggleDisabled = false,
  sidebarId = "workspace-sidebar",
  hideHistory = false,
  maximized,
  collapsed,
  onToggleSidebar,
  refresh,
}: {
  commands?: WindowCommands;
  shortcutBindings?: WindowShortcutBindings;
  sidebarToggleDisabled?: boolean;
  sidebarId?: string;
  hideHistory?: boolean;
  maximized: boolean;
  collapsed: boolean;
  onToggleSidebar: () => void;
  refresh: () => Promise<boolean>;
}) {
  const pending = useRef(false);
  const [error, setError] = useState("");
  async function run(operation: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setError("");
    try {
      await operation();
      if (operation === toggleMaximizeWindow) await refresh();
    } catch {
      setError("窗口操作失败，请重试。");
    } finally {
      pending.current = false;
    }
  }
  const sidebarLabel = collapsed ? "展开侧栏" : "收起侧栏";
  const maximizeLabel = maximized ? "还原窗口" : "最大化窗口";
  return (
    <header className="window-titlebar" aria-label="窗口标题栏">
      <button
        type="button"
        className="window-sidebar-toggle"
        aria-label={sidebarLabel}
        data-hover-tag={sidebarLabel}
        data-hover-expanded="allow"
        aria-controls={sidebarId}
        aria-expanded={!collapsed}
        disabled={sidebarToggleDisabled}
        onClick={onToggleSidebar}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="11" rx="2.5" />
          <path d="M6 3v10" />
        </svg>
      </button>
      {!hideHistory &&
        (commands.goBack || commands.goForward) &&
        (["goBack", "goForward"] as const).map((key) => {
          const command = commands[key];
          const label = windowCommandLabels[key];
          const shortcut = getWindowShortcutLabel(key, shortcutBindings);
          return (
            <button
              key={key}
              type="button"
              className="window-history-button"
              aria-label={label}
              aria-keyshortcuts={
                command ? getWindowAriaShortcuts(key, shortcutBindings) : undefined
              }
              data-hover-tag={label}
              data-hover-key={command && shortcut}
              title={command?.enabled === false ? command.disabledReason : undefined}
              disabled={!command || command.enabled === false}
              onClick={() => command?.run()}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d={key === "goBack" ? "m10 3.5-4.5 4.5 4.5 4.5" : "m6 3.5 4.5 4.5L6 12.5"}
                />
              </svg>
            </button>
          );
        })}
      <ApplicationMenu
        commands={commands}
        shortcutBindings={shortcutBindings}
        onCloseWindow={() => run(closeWindow)}
        onError={setError}
      />
      {error && (
        <span className="window-control-status" role="status">
          {error}
        </span>
      )}
      <div
        className="window-drag-region electrobun-webkit-app-region-drag"
        aria-hidden="true"
        onMouseDown={(event) => {
          if (event.button !== 0 || event.detail > 1) event.stopPropagation();
        }}
        onDoubleClick={(event) => {
          if (event.button === 0) void run(toggleMaximizeWindow);
        }}
      />
      <div className="window-caption-controls" role="group" aria-label="窗口控制">
        {(
          [
            ["最小化窗口", minimizeWindow, "M2 8h12"],
            [
              maximizeLabel,
              toggleMaximizeWindow,
              maximized ? "M5 4V2h9v9h-2 M2 5h9v9H2z" : "M3 3h10v10H3z",
            ],
            ["关闭窗口", closeWindow, "M3 3l10 10m0-10L3 13"],
          ] as const
        ).map(([label, operation, path]) => (
          <button
            type="button"
            key={label}
            className={operation === closeWindow ? "window-caption-close" : undefined}
            aria-label={label}
            data-hover-tag={label}
            onClick={() => void run(operation)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d={path} />
            </svg>
          </button>
        ))}
      </div>
    </header>
  );
}
