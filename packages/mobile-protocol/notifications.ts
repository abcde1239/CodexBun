import type { Progress } from "./chats.ts";
export const notificationFormatHeader = "X-CodexBun-Notification-Format";
export const notificationPushPath = "/v1/notifications/push";
export const notificationWake = "codexbun-notification-sync";
export type NotificationPushStatus =
  | "unconfigured"
  | "unregistered"
  | "registered"
  | "accepted"
  | "provider-error";

export function isExpoPushToken(value: unknown): value is string {
  return (
    typeof value === "string" && /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{16,128}\]$/.test(value)
  );
}

export type ResponseStatus =
  | Exclude<Progress["status"], "pending">
  | "commandApproval"
  | "fileApproval"
  | "question";
export function legacyResponse(status: ResponseStatus) {
  return status !== "commandApproval" && status !== "fileApproval" && status !== "question";
}
const responseStatuses = {
  completed: true,
  commandApproval: true,
  fileApproval: true,
  question: true,
  failed: true,
  interrupted: true,
  unknown: true,
} satisfies Record<ResponseStatus, true>;
export type ResponseFeed = {
  instance: string;
  latest: number;
  events: { sequence: number; status: ResponseStatus; subagent?: true }[];
};
export function isResponseFeed(value: unknown): value is ResponseFeed {
  if (!value || typeof value !== "object") return false;
  const { instance, latest, events } = value as ResponseFeed;
  return (
    typeof instance === "string" &&
    /^[a-f0-9-]{36}$/i.test(instance) &&
    Number.isSafeInteger(latest) &&
    latest >= 0 &&
    Array.isArray(events) &&
    events.length <= 256 &&
    events.every(
      (e, i) =>
        e &&
        Number.isSafeInteger(e.sequence) &&
        e.sequence > (i ? events[i - 1].sequence : 0) &&
        e.sequence <= latest &&
        (e.subagent === undefined || e.subagent === true) &&
        typeof e.status === "string" &&
        Object.hasOwn(responseStatuses, e.status),
    )
  );
}
