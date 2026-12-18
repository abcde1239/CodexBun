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
        取消暂存…
      </button>
    );
  return (
    <div
      role="group"
      aria-label="确认取消暂存"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
    >
      <p>
        取消暂存 <bdi>{path}</bdi>
        ？此操作只修改暂存区，不会改动工作文件。请先停止其他可能修改此仓库的操作。
      </p>
      <button type="button" ref={cancel} aria-disabled={busy} onClick={dismiss}>
        返回
      </button>{" "}
      <button
        type="button"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) onConfirm();
        }}
      >
        确认取消暂存
      </button>
    </div>
  );
}
