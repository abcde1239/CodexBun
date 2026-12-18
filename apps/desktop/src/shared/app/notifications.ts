import { turnErrorStatus, type DesktopConversationEvent } from "../conversation/conversation.ts";
import type { ResponseStatus } from "@codexbun/mobile-protocol/notifications";

export function noticeStatus(event: DesktopConversationEvent["event"]): ResponseStatus | undefined {
  switch (event.type) {
    case "subAgentCompleted":
      return "completed";
    case "completed":
    case "interrupted":
      return event.type;
    case "commandApprovalRequested":
      return "commandApproval";
    case "fileApprovalRequested":
      return "fileApproval";
    case "planQuestionRequested":
      return "question";
    case "error":
      return turnErrorStatus(event);
  }
}
export function noticePreference(status: ResponseStatus) {
  if (status === "completed") return "completed";
  if (status === "commandApproval" || status === "fileApproval") return "approvals";
  if (status === "question") return "questions";
  return "attention";
}

export type DesktopNotificationPreferences = {
  questions: boolean;
  backgroundCompletion: boolean;
  subagents: boolean;
  alternateSound: boolean;
  enabled: boolean;
  sound: boolean;
  completed: boolean;
  attention: boolean;
  approvals: boolean;
};
export type DesktopNotificationUpdate =
  | DesktopNotificationPreferences
  | { key: keyof DesktopNotificationPreferences; checked: boolean };
export const defaultDesktopNotifications: DesktopNotificationPreferences = {
  questions: true,
  backgroundCompletion: false,
  subagents: false,
  alternateSound: false,
  enabled: false,
  sound: true,
  completed: true,
  attention: true,
  approvals: true,
};
export function shouldNotify(
  preferences: DesktopNotificationPreferences,
  status: ResponseStatus,
  desktopFocused: boolean,
  subagent: boolean,
) {
  return (
    preferences[noticePreference(status)] &&
    (!subagent || preferences.subagents) &&
    !(status === "completed" && desktopFocused && preferences.backgroundCompletion)
  );
}
export type DesktopChatRoute = { workspacePath: string; threadId: string; local?: boolean };
export type DesktopActivation = DesktopChatRoute | { command: "new-chat" | "pet-settings" };
export type DesktopTrayPreferences = { pinned: string[]; unread: string[] };
export const desktopNoticeLimit = 50;

export type DesktopNotice = {
  id: string;
  workspacePath: string;
  threadId: string;
  title: string;
  createdAt: number;
};
