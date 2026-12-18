import { invalid } from "../errors.ts";
import { allowedKeys, record } from "../request.ts";

type ChromeProfileSide = "left" | "right";
type LaunchRequest = { action: "launch" } & (
  | { profileSide?: ChromeProfileSide; profileIndex?: never }
  | { profileIndex: number; profileSide?: never }
);
export type DailyWindowId = { pid: number; window_id: number };
export type DailyNavigationDelivery = "background" | "foreground";

export type DailyBrowserRequest =
  | { action: "discover"; pid?: never; window_id?: never }
  | ({ action: "discover" } & DailyWindowId)
  | { action: "shared_metadata" }
  | LaunchRequest
  | ({ action: "page_info" } & DailyWindowId)
  | ({
      action: "open_url";
      url: string;
      delivery_mode?: DailyNavigationDelivery;
      /** Set internally only after preflighting a matching read action. */
      page_info?: true;
    } & DailyWindowId);

export const userBrowserActionNames = [
  "discover",
  "launch",
  "page_info",
  "goto_url",
  "shared_metadata",
] as const;

export const userBrowserActionProperties = {
  delivery_mode: {
    type: "string",
    enum: ["background", "foreground"],
    description:
      "User goto_url only. Controls the final Enter key: background never switches foreground windows; foreground waits for Windows input to go idle. If omitted, try background and switch only after a definite refusal before submission. Address preparation always stays in the background.",
  },
  profileSide: {
    enum: ["left", "right"],
    description: "User launch only: verified side in the picker. Do not combine with profileIndex.",
  },
  profileIndex: {
    type: "integer",
    minimum: 1,
    maximum: 4,
    description:
      "User launch only: verified picker candidate number. Do not combine with profileSide.",
  },
  pid: {
    type: "integer",
    minimum: 1,
    maximum: 0xffffffff,
    description:
      "User goto_url, page_info, capture_screenshot, or discover only. Use the exact PID with its window_id.",
  },
  window_id: {
    type: "integer",
    minimum: 1,
    description:
      "User goto_url, page_info, capture_screenshot, or discover only. Use the exact window ID with its PID.",
  },
};

export const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
export const row = (value: unknown): Record<string, unknown> => (record(value) ? value : {});

export function exactHttps(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 500 ||
    /[\s\\\p{Cc}\p{Cf}\p{Cs}]/u.test(value) ||
    /%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu.test(value)
  )
    return false;
  const authority = /^https:\/\/([^/?#]+)(?:[/?#]|$)/u.exec(value)?.[1];
  if (!authority || !/^[\da-z.:[\]-]+$/iu.test(authority)) return false;
  try {
    const url = new URL(value);
    return (
      !!url.hostname &&
      !url.username &&
      !url.password &&
      (authority.toLowerCase() === url.host ||
        (!url.port && authority.toLowerCase() === `${url.host}:443`))
    );
  } catch {
    return false;
  }
}

function parseDailyAction(
  value: unknown,
  navigation: "open_url" | "goto_url",
): DailyBrowserRequest {
  if (!record(value)) throw invalid();
  const args = value;
  const only = (...fields: string[]) => allowedKeys(args, fields);
  if (args.action === "discover" && only("action")) return { action: "discover" };
  if (args.action === "shared_metadata" && only("action")) return { action: "shared_metadata" };
  if (
    (args.action === "discover" || args.action === "page_info") &&
    only("action", "pid", "window_id") &&
    positive(args.pid) &&
    args.pid <= 0xffffffff &&
    positive(args.window_id)
  )
    return { action: args.action, pid: args.pid, window_id: args.window_id };
  if (args.action === "launch" && only("action", "profileSide", "profileIndex")) {
    const hasSide = Object.hasOwn(args, "profileSide");
    const hasIndex = Object.hasOwn(args, "profileIndex");
    if (!hasSide && !hasIndex) return { action: "launch" };
    if (!hasIndex && (args.profileSide === "left" || args.profileSide === "right"))
      return { action: "launch", profileSide: args.profileSide };
    if (!hasSide && positive(args.profileIndex) && args.profileIndex <= 4)
      return { action: "launch", profileIndex: args.profileIndex };
  }
  if (
    args.action === navigation &&
    only("action", "pid", "window_id", "url", "delivery_mode") &&
    (!Object.hasOwn(args, "delivery_mode") ||
      args.delivery_mode === "background" ||
      args.delivery_mode === "foreground") &&
    positive(args.pid) &&
    args.pid <= 0xffffffff &&
    positive(args.window_id) &&
    exactHttps(args.url)
  )
    return {
      action: "open_url",
      pid: args.pid,
      window_id: args.window_id,
      url: args.url,
      ...((args.delivery_mode === "background" || args.delivery_mode === "foreground") && {
        delivery_mode: args.delivery_mode,
      }),
    };
  throw invalid();
}

export function parseDailyBrowserArguments(value: unknown): DailyBrowserRequest {
  return parseDailyAction(value, "open_url");
}

/** The public action keeps its common name; native Chrome uses open_url internally. */
export function parseUserBrowserAction(value: unknown): DailyBrowserRequest {
  return parseDailyAction(value, "goto_url");
}
