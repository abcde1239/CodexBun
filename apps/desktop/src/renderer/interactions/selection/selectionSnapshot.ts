const message = ".chat-reply .message-markdown, .chat-prompt, .chat-reply-plain";
const controls =
  'button, a, input, textarea, [contenteditable], [role="button"], dialog, .markdown-block-actions';

export function messageAt(viewport: HTMLElement, node: EventTarget | null) {
  const element = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
  const body = element?.closest<HTMLElement>(message);
  if (!body || !viewport.contains(body) || element?.closest(controls)) return;
  return body;
}

export function selectionSnapshot(viewport: HTMLElement) {
  const selection = viewport.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const body = messageAt(viewport, selection.anchorNode);
  if (!body || messageAt(viewport, selection.focusNode) !== body) return;
  const text = selection.toString().replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!text.trim()) return;
  const range = selection.getRangeAt(0).cloneRange();
  return { body, range, text };
}

// Keep text/plain unchanged for native and cross-application drops.
export const quoteDragType = "application/x-codexbun-message-quote";

export function quoteText(text: string) {
  return text.replace(/^/gm, "> ") + "\n\n";
}

export function appendQuote(draft: string, quote: string) {
  return draft + (draft && !draft.endsWith("\n") ? "\n" : "") + quote;
}
