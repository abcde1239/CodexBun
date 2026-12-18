import { parseExternalWebLink } from "./externalWebLink.ts";

// HTTP is available only for an explicitly addressed local development server.
export function parseBrowserAddress(value: unknown) {
  const secure = parseExternalWebLink(value);
  if (secure) return secure;
  if (
    typeof value !== "string" ||
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(value) ||
    /[\s\\\p{Cc}\p{Cf}]/u.test(value)
  )
    return;
  try {
    const url = new URL(value);
    return { url: url.href, host: url.host };
  } catch {
    return;
  }
}

export type BrowserFrame = { x: number; y: number; width: number; height: number };

export function browserAddressInput(input: string) {
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i.test(input))
    return parseBrowserAddress("http://" + input);
  return parseBrowserAddress(/^www\./i.test(input) ? "https://" + input : input);
}
export type BrowserTabState = {
  key: string;
  url: string;
  back: boolean;
  forward: boolean;
  closed?: boolean;
};
export type BrowserTabCommand = { key: string } & (
  | { action: "open" | "navigate"; url: string; remember: boolean }
  | { action: "layout"; frame: BrowserFrame | null }
  | { action: "back" | "forward" | "reload" | "external" | "close" }
);
