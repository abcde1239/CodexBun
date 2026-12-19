import { isResourceLocation } from "@renderer/services/composer/managedResources";

// Display only. Search, details and commands continue using the original catalogue record.
const identifier = /^[a-z\d]+(?:[-_][a-z\d]+)+$/i;

export function resourceListName(title: string, fallback: string) {
  const name = title.trim();
  if (!name || isResourceLocation(name)) return fallback;
  if (!identifier.test(name)) return name;
  const words = name.replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function pluginListDescription(description?: string) {
  const text = description?.trim();
  if (
    !text ||
    isResourceLocation(text) ||
    /`|\b\w+(?:_\w+)+\b|\b[\da-f]{16,}\b|(?:^|\s)--[\w-]+/i.test(text)
  )
    return undefined;
  const sentence = text.match(/^[^\r\n]*?(?:[。！？]|[.!?](?=\s|$)|(?=\r?\n|$))/u)?.[0] ?? text;
  const characters = Array.from(sentence);
  return characters.length > 120 ? `${characters.slice(0, 119).join("")}…` : sentence;
}
