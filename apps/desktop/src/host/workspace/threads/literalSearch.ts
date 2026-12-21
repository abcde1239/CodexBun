// Literal searches only. Both callers cap queries at 128 UTF-16 units.
const windowSize = 256_000;
const overlap = 128;
function findExcerpt(text: string, literal: RegExp, offset = 0) {
  const hit = literal.exec(text.slice(offset, offset + windowSize + overlap));
  if (!hit) return;
  const start = offset + hit.index;
  const end = start + hit[0].length;
  const left = Math.max(0, start - 56),
    right = Math.min(text.length, end + 72);
  return {
    before: (left ? "…" : "") + text.slice(left, start).replace(/^[\uDC00-\uDFFF]/u, ""),
    match: hit[0],
    after:
      text.slice(end, right).replace(/[\uD800-\uDBFF]$/u, "") + (right < text.length ? "…" : ""),
  };
}

// The budget belongs to one search, not one message. Many small messages must
// also give the event loop a chance to process cancellation.
export function createExcerptSearch(literal: RegExp, signal: AbortSignal) {
  let remaining = windowSize,
    count = 0;
  return async (text: string) => {
    for (let offset = 0; offset < text.length; offset += windowSize) {
      const length = Math.min(windowSize, text.length - offset);
      if (remaining < length || count >= 128) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        remaining = windowSize;
        count = 0;
      }
      signal.throwIfAborted();
      remaining -= length;
      count++;
      const result = findExcerpt(text, literal, offset);
      if (result) return result;
    }
  };
}
