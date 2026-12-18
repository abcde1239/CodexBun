import { useEffect, useRef, useState } from "react";
import type { HistoryOutput } from "@shared/conversation/conversation";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

export function DeferredOutput({ source, label }: { source: HistoryOutput; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const parent = ref.current?.closest("details");
    if (!parent) return;
    let live = true,
      loading = false,
      done = false;
    const show = () => {
      if (!parent.open || loading || done) return;
      loading = true;
      setFailed(false);
      void getDesktopRpc()
        .then((rpc) => rpc.request.getHistoryOutput(source))
        .then(
          (value) => {
            done = true;
            if (live) setText(value);
          },
          () => {
            if (live) setFailed(true);
          },
        )
        .finally(() => {
          loading = false;
        });
    };
    parent.addEventListener("toggle", show);
    show();
    return () => {
      live = false;
      parent.removeEventListener("toggle", show);
    };
  }, [source]);
  return (
    <div ref={ref} aria-busy={!text && !failed}>
      {text ? (
        <pre aria-label={label}>{text}</pre>
      ) : failed ? (
        <p>请重新打开会话查看输出。</p>
      ) : null}
    </div>
  );
}
