import type { MainChatPermissionMode } from "@shared/settings/permissions";

const permissionKey = (path: string, id: string) =>
  "codexBun.mainChat.permission.v1:" + JSON.stringify([path, id]);
export const threadPermissionKey = (path: string, id: string) =>
  permissionKey(path.startsWith("local-chat:") ? "local-chat:" : path, id);

export function readThreadPermission(path: string, id: string) {
  const mode = read(threadPermissionKey(path, id));
  return mode ?? (path.startsWith("local-chat:") ? read(permissionKey(path, id)) : null);
}
const changes = new EventTarget();
export const unsaved = new Map<string, MainChatPermissionMode>();

export function subscribe(notify: () => void) {
  changes.addEventListener("change", notify);
  window.addEventListener("storage", notify);
  return () => {
    changes.removeEventListener("change", notify);
    window.removeEventListener("storage", notify);
  };
}

export function read(key: string | undefined) {
  if (!key) return null;
  const override = unsaved.get(key);
  if (override !== undefined) return override;
  try {
    const mode = localStorage.getItem(key);
    if (
      mode === "full-access" ||
      mode === "request-approval" ||
      mode === "auto-review" ||
      mode === "read-only"
    )
      return mode;
  } catch {
    return null;
  }
  return null;
}

export function save(key: string, mode: MainChatPermissionMode) {
  try {
    localStorage.setItem(key, mode);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, mode);
    // A quota error can prevent replacement even though the old grant can still be removed.
    if (mode !== "full-access") {
      try {
        if (localStorage.getItem(key) === "full-access") localStorage.removeItem(key);
      } catch {
        // The override still withdraws it in this window and the UI reports the write failure.
      }
    }
  }
  changes.dispatchEvent(new Event("change"));
}
