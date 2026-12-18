import type { ResourceLabel } from "./chats.ts";

export function composeResourcePrompt(
  draft: string,
  references: readonly (ResourceLabel & { draftOffset?: number })[],
) {
  let text = "";
  let cursor = 0;
  const labels = [...references]
    .sort((a, b) => (a.draftOffset ?? 0) - (b.draftOffset ?? 0))
    .map(({ kind, name, draftOffset, presentation }) => {
      const offset = Math.max(0, Math.min(draft.length, draftOffset ?? 0));
      text += draft.slice(cursor, offset);
      const start = text.length;
      text += "@" + name;
      cursor = offset;
      return { kind, name, start, ...(presentation && { presentation }) };
    });
  return { text: text + draft.slice(cursor), labels };
}
