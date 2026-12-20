import { messages } from "../locale";
import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function BrowserTabRename({
  name,
  host,
  onSave,
  onDismiss,
}: {
  name: string;
  host: string;
  onSave: (name: string) => void;
  onDismiss: () => void;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
    input.current?.select();
  }, []);
  function dismiss() {
    dialog.current?.close();
    onDismiss();
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="browser-tab-rename"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <h3 id={heading}>{messages.renameTab}</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(input.current?.value.trim() ?? "");
          dismiss();
        }}
      >
        <label>
          {messages.tabName}
          <input
            ref={input}
            defaultValue={name}
            placeholder={host}
            dir="auto"
            maxLength={80}
            autoComplete="off"
          />
        </label>
        <div className="external-web-link-actions">
          <button type="button" onClick={dismiss}>
            {messages.cancel}
          </button>
          <button type="submit">{messages.save}</button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
