import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingIndicator } from "@renderer/features/app/components/LoadingIndicator";
import { pluginMessages } from "./pluginLocale";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { openExternalHttpsLink } from "@renderer/services/platform/externalWebLink";
import type { ResourceChange } from "@shared/resources/resourceManagement";
import "./marketplace-dialog.css";
import "../controls/settings-text-fields.css";

const { marketplace: copy } = pluginMessages;

export function MarketplaceDialog({
  onDismiss,
  onAdded,
}: {
  onDismiss: () => void;
  onAdded: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sourceInput = useRef<HTMLInputElement>(null);
  const title = useId();
  const help = useId();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    sourceInput.current?.focus();
    return () => element?.close();
  }, []);

  function dismiss() {
    if (pending.current) return;
    dialog.current?.close();
    onDismiss();
  }

  async function submit(form: HTMLFormElement) {
    const marketplace = source.trim();
    if (pending.current || !marketplace) return;
    const fields = new FormData(form);
    const gitRef = fields.get("refName");
    const paths = fields.get("sparsePaths");
    const refName = typeof gitRef === "string" ? gitRef.trim() : "";
    const sparsePaths = (typeof paths === "string" ? paths : "")
      .split(/\r?\n/)
      .map((path) => path.trim())
      .filter(Boolean);
    const request: ResourceChange = {
      group: "market",
      action: "addMarketplace",
      source: marketplace,
      ...(refName && { refName }),
      ...(sparsePaths.length && { sparsePaths }),
    };

    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeManagedResource(request, { maxRequestTime: 310_000 });
    } catch {
      setError(copy.addError);
      return;
    } finally {
      publishResourceChange();
      pending.current = false;
      setBusy(false);
    }
    // Keep the global invalidation above, but don't navigate from a dismissed dialog.
    const element = dialog.current;
    if (!element) return;
    element.close();
    onAdded();
  }

  return (
    <dialog
      ref={dialog}
      className="marketplace-dialog"
      aria-labelledby={title}
      aria-describedby={help}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
      >
        <div className="marketplace-dialog-header">
          <h2 id={title}>{copy.title}</h2>
          <button type="button" aria-label={copy.close} disabled={busy} onClick={dismiss}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <p id={help}>
          {copy.help}
          <a
            href="https://developers.openai.com/codex/plugins"
            target="_blank"
            rel="noreferrer"
            onClick={(event) => {
              if (!isDesktop) return;
              event.preventDefault();
              void openExternalHttpsLink(event.currentTarget.href).catch(() => {
                setError(copy.docsError);
              });
            }}
          >
            {copy.learnMore}
          </a>
        </p>
        <label>
          {copy.source}
          <input
            ref={sourceInput}
            className="settings-path-input"
            required
            maxLength={2048}
            value={source}
            disabled={busy}
            placeholder={copy.sourcePlaceholder}
            onChange={(event) => setSource(event.target.value)}
          />
        </label>
        <label>
          {copy.gitRef}
          <input
            className="settings-path-input"
            name="refName"
            placeholder="main"
            disabled={busy}
          />
        </label>
        <label>
          {copy.sparsePaths}
          <textarea
            className="settings-text-editor settings-code-editor settings-editor-four-rows"
            name="sparsePaths"
            placeholder="plugins/codex"
            rows={4}
            spellCheck={false}
            disabled={busy}
          />
        </label>
        {error && <Notification type="error">{error}</Notification>}
        <div className="marketplace-dialog-actions">
          <button type="button" disabled={busy} onClick={dismiss}>
            {copy.cancel}
          </button>
          <button type="submit" disabled={busy || !source.trim()} aria-busy={busy}>
            {copy.add}
            {busy && <LoadingIndicator />}
          </button>
        </div>
      </form>
    </dialog>
  );
}
