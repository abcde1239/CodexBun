import { Notification } from "@renderer/features/app/components/Notification";
import { useId, useLayoutEffect, useRef, useState } from "react";

import {
  useFullUrl,
  useWebDestination,
  useRememberSites,
} from "@renderer/features/settings/preferences/browserPreferences";
import type { ExternalWebLink } from "@shared/computer/externalWebLink";
import { openExternalHttpsLink } from "@renderer/services/platform/externalWebLink";

export type WebLinkRequest = ExternalWebLink & { destination?: "system" | "builtin" };
export function ExternalWebLinkDialog({
  target,
  onClose,
  note,
}: {
  target: WebLinkRequest;
  onClose: () => void;
  note?: string;
}) {
  const preference = useWebDestination().value;
  const destination = target.destination ?? preference;
  const remember = useRememberSites().value === "on";
  const full = useFullUrl().value === "on";
  const dialog = useRef<HTMLDialogElement>(null);
  const issued = useRef(false);
  const [status, setStatus] = useState<"ready" | "opening" | "failed">("ready");
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  async function confirm() {
    if (!dialog.current?.open || issued.current) return;
    issued.current = true;
    setStatus("opening");
    try {
      await openExternalHttpsLink(target.url, destination, remember);
      dialog.current?.close();
    } catch {
      setStatus("failed");
    }
  }

  return (
    <dialog
      ref={dialog}
      className="external-web-link-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClose={onClose}
    >
      <h1 id={titleId}>在浏览器中打开链接？</h1>
      <p id={descriptionId}>
        将使用{destination === "builtin" ? "内置浏览器" : "默认浏览器"}打开：
        <bdi dir="ltr" style={{ overflowWrap: "anywhere" }}>
          {full ? target.url : target.host}
        </bdi>
        {note && <>。{note}</>}
      </p>
      {status === "failed" && (
        <Notification type="error">无法打开浏览器。请关闭后重试。</Notification>
      )}
      <div className="external-web-link-actions">
        <form method="dialog">
          <button type="submit">{status === "ready" ? "取消" : "关闭"}</button>
        </form>
        <button type="button" onClick={() => void confirm()} disabled={status !== "ready"}>
          {status === "opening" ? "正在打开…" : "打开浏览器"}
        </button>
      </div>
    </dialog>
  );
}
