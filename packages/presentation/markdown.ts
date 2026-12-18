import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Root, Nodes } from "mdast";

import { remarkProjectPaths } from "./remarkProjectPaths";

export const markdownPlugins = [remarkGfm, remarkProjectPaths];
const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkProjectPaths, { preserveImages: true })
  .freeze();
export function parseMessageMarkdown(text: string): Root {
  return parser.runSync(parser.parse(text), text) as Root;
}
export function messageFileDestinations(text: string) {
  const images = new Set<string>();
  const links = new Set<string>();
  const linkRefs = new Set<string>();
  const imageRefs = new Set<string>();
  const definitions = new Map<string, string>();
  function visit(node: Nodes) {
    if (node.type === "link") links.add(node.url);
    if (node.type === "image") images.add(node.url);
    if (node.type === "linkReference") linkRefs.add(node.identifier);
    if (node.type === "imageReference") imageRefs.add(node.identifier);
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
    if ("children" in node) node.children.forEach(visit);
  }
  visit(parseMessageMarkdown(text));
  for (const [refs, destinations] of [
    [linkRefs, links],
    [imageRefs, images],
  ]) {
    for (const ref of refs) {
      const href = definitions.get(ref);
      if (href) destinations.add(href);
    }
  }
  return { links, images };
}
