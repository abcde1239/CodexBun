import { locale } from "@codexbun/presentation/locale";
import { useLayoutEffect, type RefObject, type PointerEventHandler } from "react";
import { createPortal } from "react-dom";
import "./sidebar-thread-hover-card.css";

const gutter = 8;
const gap = 6;
const relativeTime = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
const timeUnits = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
] as const;

function describeUpdate(updatedAt: number | undefined) {
  if (updatedAt === undefined) return;
  const date = new Date(updatedAt * 1_000);
  if (!Number.isFinite(date.getTime())) return;
  const seconds = (date.getTime() - Date.now()) / 1_000;
  const [unit, size] = timeUnits.find(([, size]) => Math.abs(seconds) >= size) ?? timeUnits[5];
  return {
    dateTime: date.toISOString(),
    label: relativeTime.format(Math.trunc(seconds / size) || 0, unit),
  };
}

export function SidebarThreadHoverCard({
  id,
  anchor,
  card,
  title,
  path,
  updatedAt,
  onPointerLeave,
}: {
  id: string;
  anchor: RefObject<HTMLLIElement | null>;
  card: RefObject<HTMLDivElement | null>;
  title: string;
  path: string;
  updatedAt?: number;
  onPointerLeave: PointerEventHandler<HTMLDivElement>;
}) {
  const project =
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() || path;
  const update = describeUpdate(updatedAt);

  useLayoutEffect(() => {
    const row = anchor.current;
    const popup = card.current;
    if (!row || !popup) return;

    const bounds = row.getBoundingClientRect();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    const { offsetWidth: cardWidth, offsetHeight: cardHeight } = popup;
    const right = bounds.right + gap;
    const left = bounds.left - gap - cardWidth;
    const placeRight =
      right + cardWidth <= width - gutter || (left < gutter && width - bounds.right >= bounds.left);
    popup.dataset.side = placeRight ? "right" : "left";
    popup.style.left = `${Math.max(gutter, Math.min(placeRight ? right : left, width - cardWidth - gutter))}px`;
    popup.style.top = `${Math.max(gutter, Math.min(bounds.top, height - cardHeight - gutter))}px`;
  }, [anchor, card, project, title, update?.label]);

  useLayoutEffect(() => {
    const link = anchor.current?.querySelector(":scope > .sidebar-item-link");
    if (!link) return;
    const previous = link.getAttribute("aria-describedby");
    const description = previous ? `${previous} ${id}` : id;
    link.setAttribute("aria-describedby", description);
    return () => {
      if (link.getAttribute("aria-describedby") !== description) return;
      if (previous === null) link.removeAttribute("aria-describedby");
      else link.setAttribute("aria-describedby", previous);
    };
  }, [anchor, id]);

  return createPortal(
    <div
      ref={card}
      id={id}
      role="tooltip"
      className="sidebar-thread-hover-card"
      onPointerDown={(event) => event.preventDefault()}
      onPointerLeave={onPointerLeave}
    >
      <div className="sidebar-thread-hover-card-line">
        <bdi className="sidebar-thread-hover-card-title">{title}</bdi>
        <svg role="img" aria-label="本机" width="14" height="14" viewBox="0 0 16 16">
          <path d="M2 3h12v8H2zM8 11v2m-3 0h6" />
        </svg>
        {update && <time dateTime={update.dateTime}>{update.label}</time>}
      </div>
      <div className="sidebar-thread-hover-card-line">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
          <path d="M2 5.5v-2h4l1.5 2H14v7H2z" />
        </svg>
        <bdi>{project}</bdi>
      </div>
    </div>,
    document.body,
  );
}
