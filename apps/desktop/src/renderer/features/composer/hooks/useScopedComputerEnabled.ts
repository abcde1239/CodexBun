import { useEffect, useState } from "react";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";

export function useScopedComputerEnabled() {
  const supported = isDesktop && /Windows/i.test(navigator.userAgent);
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!supported) return;
    let readCurrent = true;
    function changed(event: Event) {
      readCurrent = false;
      setEnabled((event as CustomEvent<{ enabled: boolean }>).detail.enabled === true);
    }
    window.addEventListener("codexbun-scoped-computer", changed);
    void getDesktopRpc()
      .then((rpc) => rpc.request.getScopedComputerEnabled())
      .then((value) => {
        if (readCurrent) setEnabled(value === true);
      })
      .catch(() => {});
    return () => {
      readCurrent = false;
      window.removeEventListener("codexbun-scoped-computer", changed);
    };
  }, [supported]);
  return supported && enabled;
}
