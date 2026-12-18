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

export const SyntaxCode = memo(function SyntaxCode({
  language,
  text,
}: {
  language?: string;
  text: string;
}) {
  const name = language?.toLowerCase();
  const content =
    name && text.length <= 64 * 1024 && tokenizer.registered(name)
      ? tokenizer.highlight(name, text).children.map(renderToken)
      : text;
  return <code className={name ? `syntax-code language-${name}` : "syntax-code"}>{content}</code>;
});
