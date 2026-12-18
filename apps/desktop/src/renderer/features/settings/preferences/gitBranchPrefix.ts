import { useSyncExternalStore } from "react";
const key = "codexBun.git.branchPrefix";
const changes = new EventTarget();

export function normalizeBranchPrefix(value: string): string | null {
  const text = value.trim();
  if (!text) return "";
  const folder = text.replace(/\/$/, "");
  if (
    folder.length > 160 ||
    !folder
      .split("/")
      .every(
        (part) =>
          /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) &&
          !part.includes("..") &&
          !part.endsWith(".") &&
          !part.endsWith(".lock"),
      )
  )
    return null;
  return folder + "/";
}
function read() {
  try {
    return normalizeBranchPrefix(window.localStorage.getItem(key) ?? "") ?? "";
  } catch {
    return "";
  }
}
function subscribe(notify: () => void) {
  const sync = (event: StorageEvent) => {
    if (event.key === key || event.key === null) notify();
  };
  changes.addEventListener("change", notify);
  window.addEventListener("storage", sync);
  return () => {
    changes.removeEventListener("change", notify);
    window.removeEventListener("storage", sync);
  };
}
export const useBranchPrefix = () => useSyncExternalStore(subscribe, read, () => "");
export function saveBranchPrefix(prefix: string) {
  if (normalizeBranchPrefix(prefix) !== prefix) throw new Error("分支前缀无效。");
  if (prefix) window.localStorage.setItem(key, prefix);
  else window.localStorage.removeItem(key);
  changes.dispatchEvent(new Event("change"));
}
export const newBranchName = (prefix: string, name: string) =>
  !name || name.startsWith(prefix) ? name : prefix + name;
