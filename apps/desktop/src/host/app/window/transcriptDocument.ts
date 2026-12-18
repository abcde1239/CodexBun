import { commonMessages, locale } from "@codexbun/presentation/locale";
import type { ThreadPeekTurn } from "@shared/workspace/workspace.ts";

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
export function transcriptDocument(title: string, turns: ThreadPeekTurn[]) {
  const body = turns
    .map(
      (turn) =>
        `<section><h2>${escape(commonMessages.you)}</h2><p>${escape(turn.prompt)}</p><h2>${escape(commonMessages.productName)}</h2>${turn.replies.map((reply) => `<p>${escape(reply.text)}</p>`).join("")}</section>`,
    )
    .join("");
  return `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="color-scheme" content="light dark"><style>body{font:16px/1.6 system-ui;margin:2rem auto;padding:0 1rem;max-width:52rem}h1{font-size:1.3rem}h2{font-size:1rem}p{white-space:pre-wrap;overflow-wrap:anywhere}</style><title>${escape(title)}</title><main><h1>${escape(title)}</h1>${body || `<p>${escape(commonMessages.noMessages)}</p>`}</main></html>`;
}
