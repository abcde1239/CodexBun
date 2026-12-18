import type { Link, Nodes, Root, Text } from "mdast";
import { commonMessages } from "./locale.ts";

// Match an entire path token, including a directory and a file extension. Consume whole
// tokens so URL fragments and shell arguments never turn into partial local links.
const pathToken =
  /^(?:\/?[a-z]:[\\/]|\.?[\\/]|[\p{L}\p{N}_.-]+[\\/])(?:[\p{L}\p{N} _.-]+[\\/])*[\p{L}\p{N} _.-]+\.[\w-]+(?:(?::|#L)\d+(?:-L?\d+)?)?$/iu;

// Plugin output directives are prose. Code blocks, inline code and existing links stay literal.
const citation = /:codex-file-citation\{((?:[a-z_]+="[^"\r\n]*"\s*)+)\}/g;

function convertCitations(node: Text, source: string): (Text | Link)[] {
  const text = node.value;
  if (!text.includes(":codex-file-citation{")) return [];
  const start = node.position?.start.offset;
  const raw = start === undefined ? undefined : source.slice(start, node.position?.end.offset);
  const originals = raw?.matchAll(citation);
  const parts: (Text | Link)[] = [];
  let end = 0;
  for (const match of text.matchAll(citation)) {
    // Markdown consumes Windows separators before punctuation (e.g. C:\work\#1.docx).
    // Restore only a matching directive, never the surrounding escaped prose.
    const original = originals?.next().value?.[1];
    const attributes =
      original &&
      /(?:^|\s)path="[a-z]:\\/i.test(original) &&
      original.replace(/\\([!-/:-@[-`{-~])/g, "$1") === match[1]
        ? original.replaceAll("\\\\", "\\")
        : match[1];
    const attrs = new Map(
      Array.from(attributes.matchAll(/([a-z_]+)="([^"]*)"/g), (m) => [m[1], m[2]] as const),
    );
    const path = attrs.get("path");
    if (!path || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) || /[\p{Cc}\p{Cf}]/u.test(path)) continue;
    const name = path.split(/[\\/]/).pop();
    if (!name) continue;
    if (end < match.index) parts.push({ type: "text", value: text.slice(end, match.index) });
    // A citation supplies a literal filesystem path, not a Markdown URL.
    const url = path.replaceAll("%", "%25").replaceAll("#", "%23");
    parts.push({ type: "link", url, children: [{ type: "text", value: name }] });
    end = match.index + match[0].length;
  }
  if (parts.length && end < text.length) parts.push({ type: "text", value: text.slice(end) });
  return parts;
}

function convert(
  node: Nodes,
  definitions: Map<string, string>,
  preserveImages: boolean,
  source: string,
) {
  if (!("children" in node) || node.type === "link" || node.type === "linkReference") return;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const child = node.children[i];
    const imageUrl =
      child.type === "image"
        ? child.url
        : child.type === "imageReference"
          ? definitions.get(child.identifier)
          : undefined;
    if (child.type === "html" && /^\s*<(?:details|summary)\b/i.test(child.value)) {
      // Preserve disclosure content as inert text. Never mount model-supplied HTML.
      const text = child.value.replace(/<\/?(?:details|summary)\b[^>]*>/gi, "\n").trim();
      if (text) {
        const value: Text = { type: "text", value: text };
        node.children.splice(
          i,
          1,
          node.type === "paragraph" ? value : { type: "paragraph", children: [value] },
        );
      }
    } else if (
      !preserveImages &&
      (child.type === "image" || child.type === "imageReference") &&
      imageUrl &&
      !imageUrl.startsWith("//") &&
      (!/^[a-z][a-z\d+.-]*:/i.test(imageUrl) ||
        /^(?:[a-z]:[\\/]|file:\/\/\/(?!\/))/i.test(imageUrl))
    ) {
      node.children.splice(i, 1, {
        type: "link",
        url: imageUrl,
        children: [{ type: "text", value: child.alt || commonMessages.image }],
      });
    } else if (
      child.type === "inlineCode" &&
      (pathToken.test(child.value) ||
        /^[\p{L}\p{N}_.-]+\.(?:[cm]?[jt]sx?|mdx?|json|toml|ya?ml|css|html|py|rs|go|sh|ps1|txt|png|apng|jpe?g|jfif|webp|gif|bmp|ico|avif|bin|pdf|docx|xlsx|pptx)(?:(?:#L|:)\d+(?:-L?\d+)?)?$/iu.test(
          child.value,
        ))
    ) {
      node.children.splice(i, 1, { type: "link", url: child.value, children: [child] });
    } else if (child.type === "text") {
      const citations = convertCitations(child, source);
      if (citations.length) {
        node.children.splice(i, 1, ...citations);
        // Continue normal path recognition in surrounding text.
        i += citations.length;
        continue;
      }
      const parts: (Text | Link)[] = [];
      let end = 0;
      for (const match of child.value.matchAll(/[^\s。、，；：！？()（）<>「」"'`]+/gu)) {
        // Prose may meet an ASCII directory without a space ("请查看src/main.ts").
        // Keep the prefix verbatim; explicit Markdown can still name mixed-script directories.
        const prefix =
          /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+(?=[a-zA-Z][\w.-]*[\\/])/u.exec(
            match[0],
          )?.[0] ?? "";
        const token = match[0].slice(prefix.length).replace(/[.,;!]+$/, "");
        if (
          !pathToken.test(token) ||
          /^[^/\\]*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(token)
        )
          continue;
        const start = match.index + prefix.length;
        if (start > end) parts.push({ type: "text", value: child.value.slice(end, start) });
        parts.push({ type: "link", url: token, children: [{ type: "text", value: token }] });
        end = start + token.length;
      }
      if (parts.length) {
        if (end < child.value.length) parts.push({ type: "text", value: child.value.slice(end) });
        node.children.splice(i, 1, ...parts);
      }
    } else convert(child, definitions, preserveImages, source);
  }
}
export function remarkProjectPaths({ preserveImages = false } = {}) {
  return (tree: Root, file?: { value: unknown }) => {
    const definitions = new Map<string, string>();
    function collect(node: Nodes) {
      if (node.type === "definition" && !definitions.has(node.identifier))
        definitions.set(node.identifier, node.url);
      if ("children" in node) node.children.forEach(collect);
    }
    if (!preserveImages) collect(tree);
    convert(tree, definitions, preserveImages, typeof file?.value === "string" ? file.value : "");
  };
}
