import { pinKey, type SidebarPin, type SidebarPins } from "../../hooks/useSidebarPins";

export function SidebarPinButton({
  pin,
  pins,
  onBeforeToggle,
}: {
  pin: SidebarPin;
  pins: SidebarPins;
  onBeforeToggle?: () => void;
}) {
  const pinned = pins.keys.has(pinKey(pin));
  const label = `${pinned ? "取消置顶" : "置顶"}${pin.threadId === null ? "项目" : "会话"}：${pin.title}`;
  return (
    <button
      type="button"
      className="sidebar-pin"
      aria-label={label}
      data-hover-tag={label}
      onClick={() => {
        onBeforeToggle?.();
        pins.toggle(pin);
      }}
    >
      <svg
        aria-hidden="true"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m16 3 5 5-3 1-4 4-.5 3.5-2 2-3-4-4-3 2-2L10 9l4-4 2-2ZM8.5 15.5 3 21" />
        {pinned && <path d="m3 3 18 18" />}
      </svg>
    </button>
  );
}
