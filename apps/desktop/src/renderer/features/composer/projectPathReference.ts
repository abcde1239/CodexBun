export function replaceWithProjectPath(
  draft: string,
  path: string,
  { start, end }: { start: number; end: number },
) {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const leading = before && !/\s$/u.test(before) ? " " : "";
  const quoted = JSON.stringify(path);
  const inserted = leading + quoted + (/^\s/u.test(after) ? "" : " ");
  return {
    text: before + inserted + after,
    caret: start + inserted.length,
    inserted,
    quoteStart: start + leading.length,
    quoteEnd: start + leading.length + quoted.length,
  };
}
