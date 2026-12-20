import { gitMessages as copy } from "../locale";
import { useEffect, useRef, useState } from "react";

export function GitUnstageAction({
  path,
  busy,
  onConfirm,
}: {
  path: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (confirming) cancel.current?.focus({ preventScroll: true });
    else if (returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [confirming]);
  function dismiss() {
    if (busy) return;
    returnFocus.current = true;
    setConfirming(false);
  }
  if (!confirming)
    return (
      <button type="button" ref={trigger} disabled={busy} onClick={() => setConfirming(true)}>
        {copy.unstage}
      </button>
    );
  return (
    <div
      role="group"
      aria-label={copy.confirmUnstage}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      <p>
        {copy.unstagePrefix} <bdi>{path}</bdi>
        {copy.unstageWarning}
      </p>
      <button type="button" ref={cancel} aria-disabled={busy} onClick={dismiss}>
        {copy.back}
      </button>{" "}
      <button
        type="button"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) onConfirm();
        }}
      >
        {copy.confirmUnstage}
      </button>
    </div>
  );
}
