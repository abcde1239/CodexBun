import { messages } from "../locale";
import { useState } from "react";
import { ToolIcon } from "./ToolIcon";
export function CopyAction({ text, label }: { text: string; label: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="pane-copy"
        aria-label={label}
        data-hover-tag={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setFailed(false);
          } catch {
            setFailed(true);
          }
        }}
      >
        <ToolIcon name="copy" />
      </button>
      {failed && <span role="status">{messages.copyFailed}</span>}
    </>
  );
}
