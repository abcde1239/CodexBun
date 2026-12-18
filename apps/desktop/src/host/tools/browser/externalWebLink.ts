import { parseExternalWebLink } from "../../../shared/computer/externalWebLink.ts";

export function openExternalHttpsLink(value: unknown, openInBrowser: (url: string) => boolean) {
  const target = parseExternalWebLink(value);
  if (!target) throw new Error("Only HTTPS addresses without credentials are supported.");
  if (!openInBrowser(target.url)) throw new Error("The default browser could not be opened.");
}
