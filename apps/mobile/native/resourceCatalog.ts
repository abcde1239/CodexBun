import type {
  ResourceBrowseResult,
  ResourceCatalog,
  ResourceKind,
  ResourceLabel,
  ResourceReference,
} from "@codexbun/mobile-protocol/chats";
import { composeResourcePrompt } from "@codexbun/mobile-protocol/resources";

export type ResourceSymbol = "@" | "$" | "/";

export const resourceGroups: Record<ResourceSymbol, readonly ResourceKind[]> = {
  "@": ["plugins", "skills", "apps"],
  $: ["skills", "apps"],
  "/": [],
};

export function matchesResource(item: ResourceReference, query: string, symbol: ResourceSymbol) {
  const filter = query.toLowerCase();
  return (
    resourceGroups[symbol].includes(item.kind) &&
    (item.name.toLowerCase().includes(filter) ||
      !!item.presentation?.displayName?.toLowerCase().includes(filter))
  );
}

export function mentionPresentation(item: ResourceLabel, catalog: ResourceCatalog) {
  const matches = catalog.references.filter(
    (ref) => ref.kind === item.kind && ref.name === item.name,
  );
  return (
    matches.find(
      (ref) =>
        ref.handle === item.browseHandle ||
        (item.browseHandle !== undefined && ref.browseHandle === item.browseHandle),
    )?.presentation ??
    (!catalog.partial && matches.length === 1 ? matches[0]?.presentation : undefined)
  );
}

// The mobile browse endpoint can open selected plugins and skills. Apps are reference-only.
export function selectedBrowseHandle(item: ResourceReference) {
  return item.kind === "apps" ? undefined : (item.browseHandle ?? item.handle);
}

export function optimisticResourcePrompt(
  text: string,
  references: readonly (ResourceReference & { draftOffset?: number })[],
  inline: boolean,
) {
  const labels = references.map((item) => ({
    kind: item.kind,
    name: item.name,
    draftOffset: item.draftOffset,
    presentation: item.presentation,
    browseHandle: selectedBrowseHandle(item),
  }));
  if (inline) {
    const prompt = composeResourcePrompt(text, labels);
    const ordered = [...labels].sort((a, b) => (a.draftOffset ?? 0) - (b.draftOffset ?? 0));
    return {
      text: prompt.text,
      labels: prompt.labels.map((label, i) => ({
        ...label,
        browseHandle: ordered[i]?.browseHandle,
      })),
    };
  }
  return {
    text,
    labels: labels.map(({ kind, name, presentation, browseHandle }) => ({
      kind,
      name,
      presentation,
      browseHandle,
    })),
  };
}

export function parseResourceBrowse(value: unknown): ResourceBrowseResult {
  const invalid = () => new Error("Invalid resource details");
  if (!value || typeof value !== "object") throw invalid();
  const result = value as Partial<ResourceBrowseResult>;
  const { name } = result;
  if (typeof name !== "string" || !name.trim()) throw invalid();
  if (result.kind === "skill" && typeof result.markdown === "string")
    return { kind: "skill", name, markdown: result.markdown };
  if (result.kind !== "plugin") throw invalid();
  const { description, skills, longDescription, examplePrompts } = result;
  const ids = new Set<string>();
  if (
    typeof description !== "string" ||
    (longDescription !== undefined && typeof longDescription !== "string") ||
    (examplePrompts !== undefined &&
      (!Array.isArray(examplePrompts) ||
        examplePrompts.some((text) => typeof text !== "string"))) ||
    !Array.isArray(skills) ||
    skills.length > 256
  )
    throw invalid();
  for (const skill of skills) {
    if (
      !skill ||
      typeof skill.id !== "string" ||
      !/^[0-9a-f]{64}$/.test(skill.id) ||
      ids.has(skill.id) ||
      typeof skill.name !== "string" ||
      !skill.name.trim() ||
      typeof skill.description !== "string"
    )
      throw invalid();
    ids.add(skill.id);
  }
  return { kind: "plugin", name, description, skills, longDescription, examplePrompts };
}
