import { markdownPlugins } from "@codexbun/presentation/markdown";
import type { Image, ImageReference, Nodes, Root, Text } from "mdast";

// The shared path transform turns project images into file links. Keep desktop image
// nodes intact so the renderer can apply its own project preview permissions.
const images = new WeakMap<Text, Image | ImageReference>();

function visitChildren(node: Nodes, replace: (child: Nodes) => Nodes) {
  if (!("children" in node)) return;
  const children: Nodes[] = node.children;
  for (let index = 0; index < children.length; index++) {
    const child = replace(children[index]);
    children[index] = child;
    visitChildren(child, replace);
  }
}

function holdImages() {
  return (tree: Root) => {
    visitChildren(tree, (child) => {
      if (child.type !== "image" && child.type !== "imageReference") return child;
      const placeholder: Text = { type: "text", value: "" };
      images.set(placeholder, child);
      return placeholder;
    });
  };
}

function restoreImages() {
  return (tree: Root) => {
    visitChildren(tree, (child) => (child.type === "text" ? (images.get(child) ?? child) : child));
  };
}

export const replyMarkdownPlugins = [holdImages, ...markdownPlugins, restoreImages];
