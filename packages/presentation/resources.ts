import type { ResourceKind, ResourceLabel } from "@codexbun/mobile-protocol/chats";
import { commonMessages } from "./locale.ts";

export const resourceIconPaths: Record<ResourceKind, string> = {
  skills: "M4 2h8l4 4v12H4zM12 2v5h4M7 10h6m-6 3h6",
  plugins:
    "M15.6 17.1A8.7 8.7 0 1 1 18.7 10c0 3.5-3.3 5.2-5.7 2.8M6.1 11.2l5.2-5.2 1.1 1.1a3.7 3.7 0 0 1-5.2 5.2zM5.1 8.8l2.1 2.1m1.1-5.3 2.1 2.1",
  apps: "M3 3h5.5v5.5H3zM11.5 3H17v5.5h-5.5zM3 11.5h5.5V17H3zM11.5 11.5H17V17h-5.5z",
};

export const resourceKindNames = commonMessages.resourceKinds;

export function resourceDisplayName(name: string, displayName?: string) {
  return (displayName || name).replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
}

export function resourceRuns(text: string, labels: readonly ResourceLabel[] = []) {
  const runs: (string | ResourceLabel)[] = [];
  let cursor = 0;
  for (const label of [...labels].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity))) {
    const token = "@" + label.name;
    if (label.start === undefined) {
      runs.push(text.slice(cursor));
      if (text || runs.length > 1) runs.push(" ");
      cursor = text.length;
    } else {
      if (label.start < cursor || !text.startsWith(token, label.start)) continue;
      runs.push(text.slice(cursor, label.start));
      cursor = label.start + token.length;
    }
    runs.push(label);
  }
  runs.push(text.slice(cursor));
  return runs;
}

const pluginOrder = ["word", "pdf", "excel", "slides"];
const resourceCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
type SuggestionResource = {
  kind: ResourceKind;
  name: string;
  presentation?: { displayName?: string };
};
export function resourceOrder(query: string) {
  const needle = query.toLowerCase();
  function rank(item: SuggestionResource) {
    const name = item.name.toLowerCase();
    if (!needle) {
      const index = item.kind === "plugins" ? pluginOrder.indexOf(documentPlugin(name) ?? "") : -1;
      return index < 0 ? pluginOrder.length : index;
    }
    const names = [name, item.presentation?.displayName?.toLowerCase() ?? ""];
    return names.includes(needle) ? 0 : names.some((value) => value.startsWith(needle)) ? 1 : 2;
  }
  return (a: SuggestionResource, b: SuggestionResource) =>
    rank(a) - rank(b) ||
    resourceCollator.compare(
      a.presentation?.displayName || a.name,
      b.presentation?.displayName || b.name,
    );
}

// Only used in the absence of artwork supplied by the catalog.
export function documentPlugin(name: string) {
  switch (name.toLowerCase()) {
    case "documents":
    case "word":
      return "word";
    case "spreadsheets":
    case "excel":
      return "excel";
    case "presentations":
    case "powerpoint":
      return "slides";
    case "pdf":
      return "pdf";
  }
}
