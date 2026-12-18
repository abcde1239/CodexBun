import {
  useEffect,
  useLayoutEffect,
  useState,
  type FocusEventHandler,
  type PointerEventHandler,
  type RefObject,
} from "react";
import { displayReads } from "@renderer/services/displayReads";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { glyphs } from "../menus/ActionMenuItems";

const details = displayReads<{ repository: string | null; registeredChats: number }>(30_000);
const folder =
  "M1.5 12.5V3.8a1 1 0 0 1 1-1h4l1.6 1.6h5.4a1 1 0 0 1 1 1v7.1a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1ZM2 6.8h12";
function icon(path: string | undefined) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={path} />
    </svg>
  );
}

export function SidebarProjectPreview({
  anchor,
  card,
  position,
  name,
  path,
  sourceDirectories,
  chatCount,
  pinned,
  onPin,
  onEdit,
  onPointerLeave,
  onBlur,
}: {
  anchor: RefObject<HTMLDivElement | null>;
  card: RefObject<HTMLDivElement | null>;
  position: (panel: HTMLElement, row: HTMLElement, gap: number) => void;
  name: string;
  path: string;
  sourceDirectories: string[] | undefined;
  chatCount: number | undefined;
  pinned: boolean;
  onPin: () => void;
  onEdit: (() => void) | undefined;
  onPointerLeave: PointerEventHandler<HTMLDivElement>;
  onBlur: FocusEventHandler<HTMLDivElement>;
}) {
  const paths = [...new Set([path, ...(sourceDirectories ?? [])])];
  const key = JSON.stringify(paths);
  const [info, setInfo] = useState<{ repository: string | null; registeredChats: number }>();
  useEffect(() => {
    let current = true;
    setInfo(undefined);
    void details
      .read(key, async () =>
        (await getDesktopRpc()).request.getSidebarProjectInfo({ workspacePath: path }),
      )
      .then(
        (result) => {
          if (current) setInfo(result);
        },
        () => {},
      );
    return () => {
      current = false;
    };
  }, [key, path]);

  useLayoutEffect(() => {
    const panel = card.current,
      row = anchor.current;
    if (!panel || !row) return;
    panel.showPopover?.();
    const update = () => position(panel, row, 0);
    update();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    observer?.observe(panel);
    observer?.observe(row);
    return () => observer?.disconnect();
  }, [anchor, card, position]);

  return (
    <div
      ref={card}
      popover="manual"
      role="group"
      aria-label={name + " 的项目信息"}
      className="sidebar-project-preview"
      onPointerLeave={onPointerLeave}
      onBlur={onBlur}
    >
      <div className="project-preview-heading">
        {icon(folder)}
        <strong dir="auto">{name}</strong>
        <button
          type="button"
          onClick={onPin}
          aria-pressed={pinned}
          aria-label={pinned ? "取消置顶项目" : "置顶项目"}
        >
          {icon(glyphs.pin)}
        </button>
      </div>
      {(chatCount !== undefined || info) && (
        <div className="project-preview-line">
          {icon("M2 12.2C-1 5.8 4.1 1.3 9 2.2c5.6.6 7.6 6.7 3.3 10.2a7 7 0 0 1-7.2.7L1.8 14Z")}
          {chatCount !== undefined
            ? chatCount + " 个会话"
            : "本机已登记 " + info!.registeredChats + " 个会话"}
        </div>
      )}
      <div className="project-preview-folders">
        {info?.repository && (
          <div className="project-preview-line">
            {icon(
              "M3 4v8m0-3h5a4 4 0 0 0 4-4M4.5 2.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Zm0 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Zm9-10a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
            )}
            <bdi>{info.repository}</bdi>
          </div>
        )}
        {paths.map((directory) => (
          <div className="project-preview-line" key={directory}>
            {icon(folder)}
            <bdi>{directory}</bdi>
          </div>
        ))}
      </div>
      <button className="project-preview-edit" type="button" disabled={!onEdit} onClick={onEdit}>
        {icon(glyphs.edit)}编辑项目
      </button>
    </div>
  );
}
