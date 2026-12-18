export type ExternalWebLink = { url: string; host: string };

export function parseExternalWebLink(value: unknown): ExternalWebLink | undefined {
  // Reject inputs that URL would repair (e.g. missing authority, backslashes or newlines).
  if (typeof value !== "string" || !/^https:\/\//i.test(value) || /[\s\\\p{Cc}\p{Cf}]/u.test(value))
    return;
  const authority = value.slice("https://".length).split(/[/?#]/u, 1)[0];
  if (!authority || authority.includes("@")) return;

  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return;
    // URL.host preserves non-default ports and serializes internationalized names as ASCII.
    return { url: url.href, host: url.host };
  } catch {
    return;
  }
}
