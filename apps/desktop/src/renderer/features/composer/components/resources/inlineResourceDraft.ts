import { resourceDisplayName } from "@codexbun/presentation/resources";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";

// One em and a third-em space. Word joiners keep the icon slot with its label.
export const iconSpace = "\u2003\u2060\u2004\u2060";
type Mention = { reference: ComposerResourceReference; offset: number; start: number; end: number };

export function projectDraft(text: string, references: readonly ComposerResourceReference[]) {
  const mentions: Mention[] = [];
  let value = "";
  let previous = 0;
  for (const reference of [...references].sort(
    (a, b) => (a.draftOffset ?? 0) - (b.draftOffset ?? 0),
  )) {
    const offset = Math.min(text.length, Math.max(0, reference.draftOffset ?? 0));
    value += text.slice(previous, offset);
    const start = value.length;
    value += iconSpace + resourceDisplayName(reference.name, reference.presentation?.displayName);
    mentions.push({ reference, offset, start, end: value.length });
    previous = offset;
  }
  return { text, mentions, value: value + text.slice(previous) };
}

type Projection = ReturnType<typeof projectDraft>;

export function plainDraftOffset(draft: Projection, index: number) {
  return (
    index -
    draft.mentions.reduce((sum, m) => sum + Math.max(0, Math.min(index, m.end) - m.start), 0)
  );
}

// Identity comes only from explicit selections. A pasted or typed label is ordinary text.
export function replaceRange(
  draft: Projection,
  start: number,
  end: number,
  inserted: string,
  add?: ComposerResourceReference,
  locked = false,
) {
  const left = plainDraftOffset(draft, start);
  const right = plainDraftOffset(draft, end);
  const references: ComposerResourceReference[] = [];
  let caret = left + inserted.length;
  for (const m of draft.mentions) {
    if (m.end <= start) {
      references.push(m.reference);
      caret += m.end - m.start;
    }
  }
  if (add) {
    references.push(left ? { ...add, draftOffset: left } : add);
    caret += iconSpace.length + resourceDisplayName(add.name, add.presentation?.displayName).length;
  }
  for (const m of draft.mentions) {
    if (m.end <= start) continue;
    if (m.start < end && !locked) continue;
    const offset = Math.max(right, m.offset) - right + left + inserted.length;
    references.push(
      offset === (m.reference.draftOffset ?? 0)
        ? m.reference
        : { ...m.reference, draftOffset: offset },
    );
  }
  return {
    text: draft.text.slice(0, left) + inserted + draft.text.slice(right),
    references,
    caret,
  };
}

export function changedRange(previous: string, next: string, caret?: number) {
  let start = 0;
  let end = previous.length;
  let nextEnd = next.length;
  // The browser's post-edit caret disambiguates insertion/deletion next to repeated text.
  const limit = caret ?? next.length;
  while (nextEnd > limit && end && next[nextEnd - 1] === previous[end - 1]) {
    end--;
    nextEnd--;
  }
  while (start < end && start < nextEnd && next[start] === previous[start]) start++;
  while (end > start && nextEnd > start && next[nextEnd - 1] === previous[end - 1]) {
    end--;
    nextEnd--;
  }
  return { start, end, inserted: next.slice(start, nextEnd) };
}
