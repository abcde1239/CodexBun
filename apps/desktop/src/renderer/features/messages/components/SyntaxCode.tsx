import { memo, type ReactNode } from "react";
import { common, createLowlight } from "lowlight";
import powershell from "highlight.js/lib/languages/powershell";

const tokenizer = createLowlight({ ...common, powershell });
tokenizer.registerAlias({
  typescript: ["tsx", "mts", "cts"],
  javascript: ["mjs", "cjs"],
  powershell: ["ps1", "pwsh"],
});

type Token = ReturnType<typeof tokenizer.highlight>["children"][number];
function renderToken(token: Token, index: number): ReactNode {
  if (token.type === "text") return token.value;
  if (token.type !== "element") return null;
  const classes = token.properties.className;
  return (
    <span key={index} className={Array.isArray(classes) ? classes.join(" ") : undefined}>
      {token.children.map(renderToken)}
    </span>
  );
}

// Markdown nodes live only as long as the bounded Markdown cache or mounted view.
// Retain tokens, not mounted elements or file-preview contents.
const highlights = new WeakMap<object, { name: string; text: string; tokens: Token[] }>();
function tokensFor(name: string, text: string, sourceNode?: object) {
  const cached = sourceNode && highlights.get(sourceNode);
  if (cached && cached.name === name && cached.text === text) return cached.tokens;
  const tokens = tokenizer.highlight(name, text).children;
  if (sourceNode) highlights.set(sourceNode, { name, text, tokens });
  return tokens;
}

export const SyntaxCode = memo(function SyntaxCode({
  language,
  text,
  sourceNode,
}: {
  language?: string;
  sourceNode?: object;
  text: string;
}) {
  const name = language?.toLowerCase();
  const content =
    name && text.length <= 64 * 1024 && tokenizer.registered(name)
      ? tokensFor(name, text, sourceNode).map(renderToken)
      : text;
  return <code className={name ? `syntax-code language-${name}` : "syntax-code"}>{content}</code>;
});
