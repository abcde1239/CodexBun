import { useLayoutEffect, useRef } from "react";
import { ToolIcon, fileIcon } from "./ToolIcon";
import type { ContextActionMenuAnchor } from "@renderer/features/app/components/menus/ContextActionMenu";

export const tools = {
  sidechat: "侧边聊天",
  changes: "更改",
  "turn-review": "变更",
  terminal: "终端",
  files: "文件",
} as const;
export type Tool = keyof typeof tools;
export type FileTab = `file:${string}`;
export type SideChatTab = `sidechat:${string}`;
export type BrowserTab = `browser:${string}`;
export type ToolTab =
  | Exclude<Tool, "sidechat">
  | SideChatTab
  | BrowserTab
  | `blank-${number}`
  | FileTab;
export function isBrowserTab(tab: ToolTab): tab is BrowserTab {
  return tab.startsWith("browser:");
}
export function isFileTab(tab: ToolTab | null): tab is FileTab {
  return tab?.startsWith("file:") === true;
}
export function isBlankTab(tab: ToolTab | null): tab is `blank-${number}` {
  return tab?.startsWith("blank-") === true;
}
export function isSideChatTab(tab: ToolTab | null): tab is SideChatTab {
  return tab?.startsWith("sidechat:") === true;
}
export const order: Tool[] = ["sidechat", "changes", "terminal", "files"];
export const launcherTools = ["sidechat", "terminal", "changes", "files"] as const;

export function TabStrip({
  tabs,
  active,
  visible,
  id,
  focusRequest,
  fileLabel,
  browserLabel,
  onBrowserMenu,
  sideChatLabel,
  terminalPath,
  onSelect,
  canClose,
  onClose,
}: {
  tabs: ToolTab[];
  active: ToolTab;
  visible: boolean;
  id: string;
  focusRequest?: object;
  fileLabel?: (tab: FileTab) => string | undefined;
  browserLabel?: (tab: BrowserTab) => string | undefined;
  onBrowserMenu?: (tab: BrowserTab, anchor: ContextActionMenuAnchor) => void;
  sideChatLabel: (tab: SideChatTab) => string;
  terminalPath: string;
  onSelect: (tool: ToolTab) => void;
  canClose: (tool: ToolTab) => boolean;
  onClose: (tool: ToolTab) => void;
}) {
  const refs = useRef<Partial<Record<ToolTab, HTMLButtonElement | null>>>({});
  function focus(tool: ToolTab) {
    const tab = refs.current[tool];
    tab?.focus({ preventScroll: true });
    tab?.parentElement?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
      container: "nearest",
    } as ScrollIntoViewOptions);
  }
  useLayoutEffect(() => {
    if (visible) focus(active);
  }, [active, visible, focusRequest]);
  return (
    <div className="tools-tab-list" role="tablist" aria-label="项目工具标签">
      {tabs.map((tool, index) => {
        const closable = canClose(tool);
        const blank = isBlankTab(tool);
        const file = isFileTab(tool);
        const sideChat = isSideChatTab(tool);
        const displayName = file ? fileLabel?.(tool) : undefined;
        const path = file ? (displayName ?? decodeURIComponent(tool.slice(5))) : "";
        const label = blank
          ? "空白标签页"
          : file
            ? (displayName ?? path.split("/").at(-1)!)
            : sideChat
              ? sideChatLabel(tool)
              : isBrowserTab(tool)
                ? (browserLabel?.(tool) ?? "浏览器")
                : tools[tool];
        const kind = blank
          ? "blank"
          : file
            ? "file"
            : sideChat
              ? "sidechat"
              : isBrowserTab(tool)
                ? "browser"
                : tool;
        return (
          <div className="tools-tab-item" role="presentation" key={tool}>
            <button
              type="button"
              role="tab"
              id={`${id}-tab-${tool}`}
              data-tool={kind}
              aria-label={tool === "terminal" ? `终端：${terminalPath}` : undefined}
              title={tool === "terminal" ? terminalPath : file ? path : undefined}
              aria-selected={active === tool}
              aria-controls={`${id}-panel-${tool}`}
              aria-keyshortcuts={
                kind === "browser" ? "Delete Shift+F10" : closable ? "Delete" : undefined
              }
              aria-haspopup={kind === "browser" && onBrowserMenu ? "menu" : undefined}
              tabIndex={active === tool ? 0 : -1}
              ref={(el) => {
                if (el) refs.current[tool] = el;
                else delete refs.current[tool];
              }}
              onClick={() => onSelect(tool)}
              onContextMenu={(event) => {
                if (!isBrowserTab(tool) || !onBrowserMenu) return;
                event.preventDefault();
                const pointer = event.button === 2 || event.clientX !== 0 || event.clientY !== 0;
                onBrowserMenu(tool, {
                  button: event.currentTarget,
                  point: pointer ? { x: event.clientX, y: event.clientY } : undefined,
                });
              }}
              onKeyDown={(e) => {
                if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
                if (
                  isBrowserTab(tool) &&
                  onBrowserMenu &&
                  (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))
                ) {
                  e.preventDefault();
                  onBrowserMenu(tool, { button: e.currentTarget });
                  return;
                }
                const next =
                  e.key === "ArrowRight"
                    ? (index + 1) % tabs.length
                    : e.key === "ArrowLeft"
                      ? (index + tabs.length - 1) % tabs.length
                      : e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? tabs.length - 1
                          : null;
                if (next !== null) {
                  e.preventDefault();
                  onSelect(tabs[next]!);
                }
                if (e.key === "Delete") {
                  e.preventDefault();
                  if (closable) onClose(tool);
                }
              }}
            >
              <ToolIcon
                file={file}
                name={file ? fileIcon(path) : tool === "files" ? "folders" : kind}
              />
              {tool === "terminal" ? (
                <bdi dir="ltr">{terminalPath}</bdi>
              ) : (
                <span>{tool === "files" ? "打开文件" : label}</span>
              )}
            </button>
            <button
              type="button"
              className="tools-tab-close"
              disabled={!closable}
              tabIndex={-1}
              aria-label={`关闭${blank ? label : label + "标签"}`}
              data-hover-tag={`关闭${blank ? label : label + "标签"}`}
              onClick={() => {
                if (tool !== active && visible) focus(active);
                onClose(tool);
              }}
            >
              <ToolIcon name="close" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
