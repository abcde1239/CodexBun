import type { ReactNode } from "react";
import { MessageMarkdown, type MessageLinkActions } from "./MessageMarkdown";

export function AssistantReply({
  text,
  speaker,
  children,
  ...links
}: {
  text: string;
  speaker?: string;
  children?: ReactNode;
  cacheSettled?: boolean;
} & MessageLinkActions) {
  return (
    <div className="chat-reply">
      {speaker && <span className="chat-sr-only">{speaker}</span>}
      <MessageMarkdown text={text} {...links} />
      {children}
    </div>
  );
}
