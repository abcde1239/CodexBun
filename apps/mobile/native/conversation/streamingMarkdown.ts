// Parse only sealed simple paragraphs during streaming. Containers, references
// and fenced blocks can span blank lines; preserve their exact text until final.
export function stableMarkdownEnd(text: string) {
  let end = 0;
  for (const match of text.matchAll(/\r?\n(?:[ \t]*\r?\n)+/g)) {
    const block = text.slice(end, match.index);
    if (/^(?:[ \t]|>|[-+*]\s|\d+[.)]\s|~~~|```|<)|[[\]|]/m.test(block)) break;
    end = match.index + match[0].length;
  }
  return end;
}
