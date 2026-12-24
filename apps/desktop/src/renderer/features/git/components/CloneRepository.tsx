import { useNotification } from "@renderer/features/app/components/Notification";
import { gitMessages as copy } from "../locale";
import { useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
export function CloneRepository() {
  const [url, setUrl] = useState(""),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false);
  const active = useRef<symbol | null>(null);
  const [notice, notify] = useNotification();
  return (
    <details className="environment-editor">
      <summary>{copy.cloneRepository}</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (active.current) return;
          active.current = Symbol();
          setBusy(true);
          notify();
          try {
            const result = await (
              await getDesktopRpc()
            ).request.cloneRepository({ url, name }, { maxRequestTime: 300000 });
            if (result) notify(copy.cloneDone(result.path), "success");
            else notify();
          } catch (error) {
            notify(error instanceof Error ? error.message : copy.cloneFailed);
          } finally {
            active.current = null;
            setBusy(false);
          }
        }}
      >
        <label>
          {copy.repositoryAddress}
          <input required disabled={busy} value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label>
          {copy.newFolder}
          <input required disabled={busy} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button disabled={busy}>{busy ? copy.cloning : copy.selectParentAndClone}</button>
        {busy && (
          <button
            type="button"
            onClick={async () => {
              const attempt = active.current;
              if (!attempt) return;
              try {
                const rpc = await getDesktopRpc();
                if (active.current !== attempt) return;
                await rpc.request.cancelRepositoryClone();
                if (active.current === attempt) notify(copy.cloneStopRequested, "info");
              } catch {
                if (active.current === attempt) notify(copy.cloneStopFailed);
              }
            }}
          >
            {copy.stopClone}
          </button>
        )}
      </form>
      {notice}
    </details>
  );
}
