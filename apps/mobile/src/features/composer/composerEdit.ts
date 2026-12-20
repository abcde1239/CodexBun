import { findComposerToken } from "@codexbun/presentation/composer";
import { resourceDisplayName } from "@codexbun/presentation/resources";
import type { DraftReference } from "../resources/ResourceMention";

export type ComposerSelection = { start: number; end: number };

// Local-only reference; unlike a resource handle this must never go over the wire.
export const computerReference = {
  kind: "apps",
  name: "Computer",
  handle: "local-computer",
  draftOffset: 0,
} as const;
export function computerPrompt(text: string, references: readonly DraftReference[]) {
  const item = references.find((ref) => ref.handle === computerReference.handle);
  if (!item || item.draftOffset === undefined) return text;
  const suffix = text.slice(item.draftOffset);
  return text.slice(0, item.draftOffset) + "@Computer" + (/^\s/u.test(suffix) ? "" : " ") + suffix;
}
const glyphs = { apps: "▦", plugins: "⌁", skills: "✦" };

export function presentComposer(draft: string, references: readonly DraftReference[]) {
  const spans = [];
  let text = "";
  let cursor = 0;
  for (const item of [...references].sort(
    (a, b) => (a.draftOffset ?? Infinity) - (b.draftOffset ?? Infinity),
  )) {
    if (item.draftOffset === undefined) continue;
    const offset = Math.max(cursor, Math.min(draft.length, item.draftOffset));
    const label = resourceDisplayName(item.name, item.presentation?.displayName)
      .replace(/\s+/g, " ")
      .trim();
    const glyph = item.handle === computerReference.handle ? "@" : glyphs[item.kind];
    text += draft.slice(cursor, offset);
    const start = text.length;
    const body = `${glyph}\u00a0${label}`;
    text += body;
    spans.push({ item, start, end: text.length, glyph, label, body });
    cursor = offset;
  }
  return { text: text + draft.slice(cursor), spans };
}

export type ComposerPresentation = ReturnType<typeof presentComposer>;

export function plainComposerOffset(editor: ComposerPresentation, offset: number) {
  return editor.spans.reduce(
    (plain, span) => plain - Math.max(0, Math.min(offset, span.end) - span.start),
    offset,
  );
}

// Prefer the actual native selection when repeated characters make the change ambiguous.
export function nativeReplacement(before: string, after: string, selection: ComposerSelection) {
  const { start, end } = selection;
  const delta = after.length - before.length;
  const selectedEnd = end + delta;
  if (
    selectedEnd >= start &&
    before.slice(0, start) === after.slice(0, start) &&
    before.slice(end) === after.slice(selectedEnd)
  )
    return { start, end, insert: after.slice(start, selectedEnd) };
  if (start === end && delta < 0) {
    const left = start + delta;
    if (left >= 0 && before.slice(0, left) + before.slice(start) === after)
      return { start: left, end: start, insert: "" };
    if (before.slice(0, start) + before.slice(start - delta) === after)
      return { start, end: start - delta, insert: "" };
  }
  let left = 0;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (left < oldEnd && left < newEnd && before[left] === after[left]) left++;
  while (oldEnd > left && newEnd > left && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return { start: left, end: oldEnd, insert: after.slice(left, newEnd) };
}

export function replaceComposer(
  editor: ComposerPresentation,
  references: readonly DraftReference[],
  start: number,
  end: number,
  insert: string,
  add?: DraftReference,
) {
  // A partial edit of a displayed reference replaces the entire reference.
  for (const span of editor.spans) {
    if (span.start < end && start < span.end) {
      start = Math.min(start, span.start);
      end = Math.max(end, span.end);
    }
  }
  const text = editor.text.slice(0, start) + insert + editor.text.slice(end);
  const shift = start + insert.length - end;
  const surviving = new Map<string, DraftReference>();
  let draft = "";
  let cursor = 0;
  let offset = start;
  for (const span of editor.spans) {
    const before = span.end <= start;
    if (!before && span.start < end) continue;
    const nextStart = span.start + (before ? 0 : shift);
    draft += text.slice(cursor, nextStart);
    surviving.set(span.item.handle, { ...span.item, draftOffset: draft.length });
    const width = span.end - span.start;
    if (before) offset -= width;
    cursor = nextStart + width;
  }
  draft += text.slice(cursor);
  const next = references.flatMap((item) => {
    if (item.draftOffset === undefined) return [item];
    const survivor = surviving.get(item.handle);
    return survivor ? [survivor] : [];
  });
  if (add) {
    if (add.draftOffset === undefined) next.push(add);
    else {
      const following = editor.spans.find((span) => span.start >= end);
      const index = following && next.findIndex((item) => item.handle === following.item.handle);
      next.splice(index === undefined || index < 0 ? next.length : index, 0, {
        ...add,
        draftOffset: offset + insert.length,
      });
    }
  }
  const rendered = presentComposer(draft, next);
  const added = add && rendered.spans.find((span) => span.item.handle === add.handle);
  return {
    draft,
    references: next,
    caret: added ? added.end : start + insert.length,
    rendered,
    draftEdit: {
      start: plainComposerOffset(editor, start),
      end: plainComposerOffset(editor, end),
      length: insert.length,
      invalidateInterior: added !== undefined,
    },
  };
}

export function composerTrigger(
  editor: ComposerPresentation,
  { start, end }: ComposerSelection,
  editing = false,
) {
  let segmentStart = 0;
  for (const span of editor.spans) {
    if (span.start < end && end < span.end) return null;
    if (span.end <= end) segmentStart = span.end;
  }
  const segment = editor.text.slice(segmentStart);
  const token = findComposerToken(
    segment,
    { start: start - segmentStart, end: end - segmentStart },
    editing,
  );
  // A span is a mention boundary, but it still occupies this line for slash commands.
  if (
    token?.trigger === "/" &&
    segmentStart &&
    !(editing ? token.start > 0 : segment.slice(0, token.start).includes("\n"))
  )
    return null;
  return token && { ...token, start: token.start + segmentStart, end: token.end + segmentStart };
}
