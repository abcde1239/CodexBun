import { Notification } from "@renderer/features/app/components/Notification";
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
      {failed && (
        <Notification type="error" onClose={() => setFailed(false)}>
          {messages.copyFailed}
        </Notification>
      )}
    </>
  );
}
