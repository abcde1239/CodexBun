import { uiText } from "@renderer/features/settings/menuLocale";
import { useWindowCommandHint } from "@renderer/features/app/utils/windowShortcutHints";
import { useCallback, useId, useRef, useState } from "react";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { PetSettingsMenu } from "../appearance/PetSettingsMenu";
export function SettingsButton({
  iconOnly = false,
  current = false,
  onOpen,
}: {
  iconOnly?: boolean;
  current?: boolean;
  onOpen: () => void;
}) {
  const hint = useWindowCommandHint("openSettings");
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const keyboardOpen = useRef(false);
  const closeMenu = useCallback(() => setOpen(false), []);
  return (
    <div className="appearance-settings">
      <button
        className="appearance-trigger"
        ref={trigger}
        type="button"
        data-hover-tag={iconOnly || hint["data-hover-key"] ? uiText.settings : undefined}
        {...(!isDesktop && hint)}
        aria-haspopup={isDesktop ? "menu" : undefined}
        aria-expanded={isDesktop ? open : undefined}
        aria-controls={open ? id : undefined}
        aria-label={uiText.settings}
        aria-current={current ? "page" : undefined}
        onClick={
          isDesktop
            ? (event) => {
                keyboardOpen.current = event.detail === 0;
                setOpen(!open);
              }
            : onOpen
        }
        onKeyDown={(event) => {
          if (open && (event.key === "Escape" || event.key === "Tab")) {
            closeMenu();
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
            }
            return;
          }
          if (isDesktop && event.key === "ArrowDown") {
            event.preventDefault();
            keyboardOpen.current = true;
            setOpen(true);
            if (open) document.getElementById(id)?.querySelector("button")?.focus();
          }
        }}
      >
        <SettingsIcon iconOnly />
        {!iconOnly && <span className="appearance-label">{uiText.settings}</span>}
      </button>
      {open && (
        <PetSettingsMenu
          id={id}
          trigger={trigger}
          focusFirst={keyboardOpen.current}
          onClose={closeMenu}
          onSettings={onOpen}
          shortcut={hint["data-hover-key"]}
        />
      )}
    </div>
  );
}

export function SettingsIcon({ iconOnly = true }: { iconOnly?: boolean } = {}) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      {iconOnly ? (
        <>
          <path
            strokeLinejoin="round"
            d="m9.6 3 .5-1h3.8l.7 2.2 2 .9 2.1-.6 1.9 3.2-1.5 1.8.2 2.4 1.5 1.8-1.9 3.3-2.3-.4-1.9 1.2-.5 2.2h-3.9l-.7-2.2-2-1-2.1.5L3.6 14l1.5-1.7-.1-2.4-1.5-1.8 1.9-3.3 2.3.4 1.8-1z"
          />
          <circle cx="12" cy="11" r="3.2" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  );
}
