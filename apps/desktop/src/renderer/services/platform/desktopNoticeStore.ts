import { desktopNoticeLimit, type DesktopNotice } from "@shared/app/notifications";

const listeners = new Set<() => void>();
let entries: DesktopNotice[] = [];

export const desktopNoticeSnapshot = () => entries;
export function subscribeDesktopNotices(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function updateDesktopNotices(next: DesktopNotice[]) {
  entries = next.slice(0, desktopNoticeLimit);
  for (const listener of listeners) listener();
}
export function publishDesktopNotice(entry: DesktopNotice) {
  if (!entries.some((row) => row.id === entry.id)) updateDesktopNotices([entry, ...entries]);
}
