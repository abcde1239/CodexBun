import { useEffect } from "react";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
export function useDesktopNotificationFocus() {
  useEffect(() => {
    if (!isDesktop) return;
    const publish = () =>
      void getDesktopRpc()
        .then((rpc) =>
          rpc.request.setNotificationWindowFocus({
            focused: document.hasFocus() && document.visibilityState === "visible",
          }),
        )
        .catch(() => {});
    publish();
    window.addEventListener("focus", publish);
    window.addEventListener("blur", publish);
    document.addEventListener("visibilitychange", publish);
    return () => {
      window.removeEventListener("focus", publish);
      window.removeEventListener("blur", publish);
      document.removeEventListener("visibilitychange", publish);
    };
  }, []);
}
