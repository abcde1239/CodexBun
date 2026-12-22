import { useState, useCallback, type ComponentPropsWithRef } from "react";
import {
  ContextActionMenu,
  type ContextActionMenuAnchor,
} from "@renderer/features/app/components/menus/ContextActionMenu";
import type { MenuAction } from "@renderer/features/app/components/menus/ActionMenuItems";
import { Notification } from "@renderer/features/app/components/Notification";
import { menuLabels as labels } from "./locale";
import { imageActions } from "./imageActions";

type Props = ComponentPropsWithRef<"button"> & {
  openLabel?: string;
  copyText?: string;
  copyLabel?: string;
  imageName?: string;
  removeItem?: () => void;
  actions?: MenuAction[];
};
export function ResourceButton({
  openLabel,
  copyText,
  copyLabel,
  imageName,
  removeItem,
  actions,
  ...props
}: Props) {
  const [anchor, setAnchor] = useState<ContextActionMenuAnchor>();
  const [error, setError] = useState<string>();
  const dismiss = useCallback(() => setAnchor(undefined), []);
  const items: MenuAction[] = [];
  if (anchor) {
    if (openLabel)
      items.push({ action: "open", label: openLabel, run: () => anchor.button.click() });
    if (actions) items.push(...actions);
    if (imageName !== undefined)
      items.push(
        ...imageActions(anchor.button.querySelector("img") ?? undefined, imageName, setError),
      );
    if (copyText)
      items.push({
        action: "copy-text",
        label: copyLabel ?? labels.copyName,
        async run() {
          try {
            await navigator.clipboard.writeText(copyText);
          } catch {
            setError(labels.copyFailed);
          }
        },
      });
    if (removeItem)
      items.push({ action: "remove", separator: true, label: labels.remove, run: removeItem });
  }
  return (
    <>
      <button
        type="button"
        {...props}
        aria-keyshortcuts="Shift+F10"
        onContextMenu={(event) => {
          if (event.shiftKey || event.currentTarget.disabled) return;
          event.preventDefault();
          event.stopPropagation();
          setError(undefined);
          setAnchor({
            button: event.currentTarget,
            point: event.button === 2 ? { x: event.clientX, y: event.clientY } : undefined,
          });
        }}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          setError(undefined);
          setAnchor({ button: event.currentTarget });
        }}
      />
      {anchor && items.length > 0 && (
        <ContextActionMenu
          textOnly
          label={labels.actions}
          anchor={anchor}
          items={items}
          onDismiss={dismiss}
        />
      )}
      {error && (
        <Notification type="error" onClose={() => setError(undefined)}>
          {error}
        </Notification>
      )}
    </>
  );
}
