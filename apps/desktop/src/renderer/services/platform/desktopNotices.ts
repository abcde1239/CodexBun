import { getDesktopRpc, isDesktop } from "./electrobun";

import { desktopNoticeSnapshot, updateDesktopNotices } from "./desktopNoticeStore";
export { desktopNoticeSnapshot, subscribeDesktopNotices } from "./desktopNoticeStore";

let loaded = false;
let pending: Promise<void> | undefined;

export function loadDesktopNotices() {
  if (!isDesktop || loaded) return;
  pending ??= getDesktopRpc()
    .then((rpc) => rpc.request.getDesktopNotices())
    .then((saved) => {
      // A broadcast can arrive before the initial snapshot's response.
      const entries = desktopNoticeSnapshot();
      const received = new Set(entries.map((entry) => entry.id));
      updateDesktopNotices([...entries, ...saved.filter((entry) => !received.has(entry.id))]);
      loaded = true;
    })
    .catch(() => {
      /* Retry when the inbox opens again. */
    })
    .finally(() => {
      pending = undefined;
    });
}
