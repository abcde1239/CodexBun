import { gitMessages as copy } from "../locale";
import { useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
export function CloneRepository() {
  const [url, setUrl] = useState(""),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  return (
    <details className="environment-editor">
      <summary>{copy.cloneRepository}</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setMessage("");
          try {
            const result = await (
              await getDesktopRpc()
            ).request.cloneRepository({ url, name }, { maxRequestTime: 300000 });
            setMessage(result ? copy.cloneDone(result.path) : copy.cloneCancelled);
          } catch (error) {
            setMessage(error instanceof Error ? error.message : copy.cloneFailed);
          } finally {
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
            onClick={() =>
              void getDesktopRpc()
                .then((rpc) => rpc.request.cancelRepositoryClone())
                .then(
                  () => setMessage(copy.cloneStopRequested),
                  () => setMessage(copy.cloneStopFailed),
                )
            }
          >
            {copy.stopClone}
          </button>
        )}
      </form>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
