import { Notification } from "@renderer/features/app/components/Notification";
import { uiText } from "@renderer/features/settings/menuLocale";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  ActionMenuItems,
  menuKey,
  type MenuAction,
} from "@renderer/features/app/components/menus/ActionMenuItems";
import {
  getDesktopPetSettings,
  setDesktopPetSettings,
} from "@renderer/services/platform/desktopPet";
import { subscribeDesktopPetChanged } from "@renderer/services/platform/electrobun";
import type { DesktopPetSettings } from "@shared/app/pets";
import "@renderer/features/app/components/menus/sidebar-thread-menu.css";

export function PetSettingsMenu({
  id,
  trigger,
  focusFirst,
  shortcut,
  onClose,
  onSettings,
}: {
  id: string;
  trigger: RefObject<HTMLButtonElement | null>;
  focusFirst: boolean;
  shortcut: string | undefined;
  onClose: () => void;
  onSettings: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pet, setPet] = useState<Pick<DesktopPetSettings, "selectedKey" | "enabled">>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    let received = false;
    const unsubscribe = subscribeDesktopPetChanged((state) => {
      received = true;
      setPet(state);
      setError("");
    });
    void getDesktopPetSettings().then(
      (state) => {
        if (current && !received) setPet(state);
      },
      () => {
        if (current && !received) setError(uiText.readFailed);
      },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, []);
  useLayoutEffect(() => {
    const menu = panel.current!;
    const button = trigger.current!;
    function position() {
      const rect = button.getBoundingClientRect();
      menu.style.left =
        Math.max(8, Math.min(rect.right + 6, innerWidth - menu.offsetWidth - 8)) + "px";
      menu.style.bottom = Math.max(8, innerHeight - rect.bottom) + "px";
    }
    position();
    if (focusFirst) menu.querySelector("button")?.focus({ preventScroll: true });
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !menu.contains(event.target) &&
        !button.contains(event.target)
      )
        onClose();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", position);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", position);
    };
  }, [trigger, onClose, focusFirst]);
  function dismiss() {
    if (!panel.current) return;
    if (panel.current?.contains(document.activeElement)) trigger.current?.focus();
    onClose();
  }
  const items: MenuAction[] = [
    {
      action: "pet",
      label: !pet ? uiText.pet : pet.enabled ? uiText.hide : uiText.show,
      blocked: busy
        ? uiText.switching
        : !pet
          ? error || uiText.loading
          : !pet.selectedKey
            ? uiText.none
            : undefined,
      run: async () => {
        if (!pet?.selectedKey || busy) return;
        setBusy(true);
        try {
          await setDesktopPetSettings({ selectedKey: pet.selectedKey, enabled: !pet.enabled });
          dismiss();
        } catch {
          setError(uiText.failed);
          setBusy(false);
        }
      },
    },
    {
      action: "settings",
      glyph: "edit",
      label: uiText.settings,
      ...(shortcut && { shortcut }),
      run: () => {
        dismiss();
        onSettings();
      },
    },
  ];
  return createPortal(
    <div
      ref={panel}
      id={id}
      role="menu"
      aria-label={uiText.menu}
      className="sidebar-thread-menu pet-settings-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
          }
          dismiss();
        } else menuKey(event, items);
      }}
    >
      <ActionMenuItems id={id} items={items} choose={(item) => item.run?.(dismiss)} />
      {error && pet && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
    </div>,
    document.body,
  );
}
