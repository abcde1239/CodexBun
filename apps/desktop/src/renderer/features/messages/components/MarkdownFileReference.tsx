import { menuLabels } from "@renderer/interactions/contextMenu/locale";
import { Notification } from "@renderer/features/app/components/Notification";
import { useCallback, useState, type ReactNode } from "react";
import {
  ContextActionMenu,
  type ContextActionMenuAnchor,
} from "@renderer/features/app/components/menus/ContextActionMenu";
import type { MenuAction } from "@renderer/features/app/components/menus/ActionMenuItems";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { ToolIcon, fileIcon } from "@renderer/features/projectTools/components/ToolIcon";
import type { MessageLinkActions } from "./MessageMarkdown";

export function MarkdownFileReference({
  path,
  workspacePath,
  line,
  endLine,
  onOpen,
  external,
  children,
}: {
  path: string;
  workspacePath?: string;
  line?: number;
  endLine?: number;
  onOpen?: MessageLinkActions["onOpenProjectFile"];
  external?: boolean;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<ContextActionMenuAnchor>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const dismiss = useCallback(() => setMenu(undefined), []);
  const fullPath = workspacePath ? workspacePath.replace(/[\\/]+$/, "") + "/" + path : path;
  const displayPath = /^(?:[a-z]:[\\/]|\\\\)/i.test(fullPath)
    ? fullPath.replaceAll("/", "\\")
    : fullPath;
  const location = line ? ":" + line + (endLine ? "-" + endLine : "") : "";
  const canReveal = isDesktop && workspacePath && !workspacePath.startsWith("local-chat:");

  function open() {
    if (external) {
      setNotice(undefined);
      void getDesktopRpc()
        .then(({ request }) => request.revealLocalLocation({ path }))
        .catch(() => setNotice({ text: "无法在资源管理器中定位该路径。", error: true }));
      return;
    }
    if (!onOpen) return;
    if (endLine) onOpen(path, line, endLine);
    else if (line) onOpen(path, line);
    else onOpen(path);
  }

  function copyPath(value: string) {
    return async () => {
      try {
        await navigator.clipboard.writeText(value);
        setNotice({ text: "已复制文件路径。", error: false });
      } catch {
        setNotice({ text: "无法写入剪贴板。", error: true });
      }
    };
  }
  const items: MenuAction[] = [
    {
      action: "open",
      glyph: "file",
      label: external ? "在文件管理器中打开" : "打开文件",
      run: open,
    },
    ...(canReveal
      ? [
          {
            action: "reveal",
            glyph: "project",
            label: "在文件管理器中打开",
            async run() {
              try {
                const { request } = await getDesktopRpc();
                await request.revealProjectFile({ workspacePath, relativePath: path });
              } catch (error) {
                setNotice({
                  text: error instanceof Error ? error.message : "无法在文件管理器中定位文件。",
                  error: true,
                });
              }
            },
          },
        ]
      : []),
    {
      action: "copy",
      label: "复制路径",
      separator: true,
      run: copyPath(displayPath),
    },
    ...(!external && workspacePath && !workspacePath.startsWith("local-chat:")
      ? [{ action: "relative", glyph: "copy", label: menuLabels.relative, run: copyPath(path) }]
      : []),
  ];

  if (external && !isDesktop)
    return (
      <span className="markdown-link-text">
        {children}（
        <bdi>
          {displayPath}
          {location}
        </bdi>
        ）
      </span>
    );
  return (
    <>
      <button
        type="button"
        className="markdown-project-file"
        data-hover-tag={displayPath + location}
        data-hover-kind="path"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        aria-keyshortcuts="Shift+F10"
        onClick={open}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setNotice(undefined);
          setMenu({
            button: event.currentTarget,
            ...(event.button === 2 ? { point: { x: event.clientX, y: event.clientY } } : {}),
          });
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey)
            return;
          if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
          event.preventDefault();
          event.stopPropagation();
          setNotice(undefined);
          setMenu({ button: event.currentTarget });
        }}
      >
        {external && !path.split("\\").at(-1)?.includes(".") ? (
          <ToolIcon name="folders" />
        ) : (
          <ToolIcon file name={fileIcon(path)} />
        )}
        {children}
      </button>
      {menu && (
        <ContextActionMenu anchor={menu} items={items} label="文件引用操作" onDismiss={dismiss} />
      )}
      {notice &&
        (notice.error ? (
          <Notification type="error" onClose={() => setNotice(undefined)}>
            {notice.text}
          </Notification>
        ) : (
          <span className="chat-sr-only" role="status">
            {notice.text}
          </span>
        ))}
    </>
  );
}
