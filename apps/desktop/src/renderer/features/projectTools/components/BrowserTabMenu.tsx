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
      <h3 id={heading}>重命名标签页</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(input.current?.value.trim() ?? "");
          dismiss();
        }}
      >
        <label>
          标签名称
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
            取消
          </button>
          <button type="submit">保存</button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
