import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { commonMessages, notificationTitle, selectMessages } from "@codexbun/presentation/locale";
import {
  defaultDesktopNotifications,
  desktopNoticeLimit,
  noticeStatus,
  shouldNotify,
  type DesktopNotificationPreferences,
  type DesktopNotificationUpdate,
  type DesktopNotice,
} from "@shared/app/notifications.ts";

const messages = selectMessages({
  "zh-CN": {
    invalidPreferences: "通知偏好无效。",
    systemTitle: (title: string) => `${title} · ${commonMessages.productName}`,
    openConversation: "点击打开对应会话。",
    changedPaths: (paths: readonly string[]) => paths.join("、"),
  },
});

const authTitle = selectMessages({
  "zh-CN": "需要在外部智能体中完成验证",
  "en-US": "Sign in to the external agent",
  "ja-JP": "外部エージェントで認証が必要です",
});

type Delivery = (
  title: string,
  body: string,
  silent: boolean,
  id: string,
  alternateSound: boolean,
) => void;
const instances = new Map<string, ReturnType<typeof createDesktopNotifications>>();
export function desktopNotifications(file: string, deliver: Delivery) {
  let instance = instances.get(file);
  if (!instance) {
    instance = createDesktopNotifications(file, deliver);
    instances.set(file, instance);
  }
  return instance;
}
function createDesktopNotifications(file: string, deliver: Delivery) {
  let preferences = { ...defaultDesktopNotifications };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed.questions !== "boolean" && typeof parsed.attention === "boolean")
      preferences.questions = parsed.attention;
    if (typeof parsed.approvals !== "boolean" && typeof parsed.enabled === "boolean")
      preferences.approvals = parsed.enabled && parsed.attention !== false;
    for (const key of Object.keys(preferences) as (keyof DesktopNotificationPreferences)[])
      if (typeof parsed[key] === "boolean") preferences[key] = parsed[key];
  } catch {
    /* Use defaults on first launch. */
  }
  const listeners = new Set<(entry: DesktopNotice) => void>();
  const entries: DesktopNotice[] = [],
    seen = new Set<string>(),
    threads = new Map<string, string>();
  try {
    const saved: unknown = JSON.parse(readFileSync(file + ".inbox", "utf8"));
    if (Array.isArray(saved))
      entries.push(
        ...saved
          .filter(
            (row): row is DesktopNotice =>
              !!row &&
              typeof row.id === "string" &&
              /^[a-f0-9-]{36}$/.test(row.id) &&
              typeof row.workspacePath === "string" &&
              typeof row.threadId === "string" &&
              typeof row.title === "string" &&
              Number.isFinite(row.createdAt) &&
              row.createdAt > Date.now() - 7 * 86400000,
          )
          .slice(0, desktopNoticeLimit),
      );
  } catch {
    /* A missing inbox has no activation authority. */
  }
  function record(workspacePath: string, threadId: string, title: string) {
    const entry = { id: randomUUID(), workspacePath, threadId, title, createdAt: Date.now() };
    entries.unshift(entry);
    entries.splice(desktopNoticeLimit);
    try {
      writeFileSync(file + ".inbox", JSON.stringify(entries), { mode: 0o600 });
    } catch {
      /* In-memory inbox remains available. */
    }
    for (const listener of listeners) listener(entry);
    return entry;
  }
  function deliverStatus(entry: DesktopNotice, focused: boolean, completed: boolean) {
    if (!preferences.enabled || (focused && !completed)) return;
    try {
      deliver(
        messages.systemTitle(entry.title),
        messages.openConversation,
        !preferences.sound,
        entry.id,
        preferences.alternateSound,
      );
    } catch {
      /* The in-app inbox remains available when system delivery fails. */
    }
  }
  return {
    // External outcomes are not conversation events: never synthesize a native
    // thread, finish a parent turn or include peer-provided text in the inbox.
    delegated(
      workspacePath: string,
      threadId: string,
      status: "completed" | "failed" | "question" | "auth",
      focused: boolean,
    ) {
      const preference = status === "auth" ? "question" : status;
      const title = "A2A · " + (status === "auth" ? authTitle : notificationTitle(status));
      const entry = record(workspacePath, threadId, title);
      if (shouldNotify(preferences, preference, focused, true))
        deliverStatus(entry, focused, status === "completed");
    },
    resolve: (id: string) =>
      entries.find((entry) => entry.id === id && entry.createdAt > Date.now() - 7 * 86400000) ??
      null,
    preferences: () => ({ ...preferences }),
    set(this: void, update: DesktopNotificationUpdate) {
      if (!update || typeof update !== "object") throw new Error(messages.invalidPreferences);
      let input: DesktopNotificationPreferences;
      if ("key" in update) {
        if (
          !Object.hasOwn(defaultDesktopNotifications, update.key) ||
          typeof update.checked !== "boolean"
        )
          throw new Error(messages.invalidPreferences);
        input = { ...preferences, [update.key]: update.checked };
      } else {
        if (
          ["enabled", "sound", "completed", "attention", "approvals"].some(
            (key) => !Object.hasOwn(update, key),
          )
        )
          throw new Error(messages.invalidPreferences);
        input = { ...preferences };
        for (const key of Object.keys(preferences) as (keyof DesktopNotificationPreferences)[])
          if (Object.hasOwn(update, key)) input[key] = update[key];
        if (!Object.hasOwn(update, "questions")) input.questions = update.attention;
      }
      if (
        Object.keys(defaultDesktopNotifications).some(
          (key) => typeof input[key as keyof DesktopNotificationPreferences] !== "boolean",
        )
      )
        throw new Error(messages.invalidPreferences);
      writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
      preferences = { ...input };
      return { ...preferences };
    },
    entries: () => entries.map((entry) => ({ ...entry })),
    subscribe(listener: (entry: DesktopNotice) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    observe({ workspacePath, requestId, event }: DesktopConversationEvent, focused: boolean) {
      const request = JSON.stringify([workspacePath, requestId]);
      const terminal =
        event.type === "completed" || event.type === "interrupted" || event.type === "error";
      const threadId = "threadId" in event ? event.threadId : threads.get(request);
      if (terminal) threads.delete(request);
      else if (threadId && threads.get(request) !== threadId) threads.set(request, threadId);
      if (!threadId) return;
      const status = noticeStatus(event);
      if (!status) return;
      const child = event.type === "subAgentCompleted";
      const key = JSON.stringify([
        workspacePath,
        requestId,
        event.type,
        event.type === "subAgentCompleted"
          ? event.itemId
          : "approvalKey" in event
            ? event.approvalKey
            : "questionKey" in event
              ? event.questionKey
              : "turnId" in event
                ? event.turnId
                : "",
      ]);
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 500) seen.delete(seen.values().next().value!);
      const approval =
        event.type === "commandApprovalRequested" || event.type === "fileApprovalRequested";
      const title = notificationTitle(status, child);
      const entry = record(workspacePath, threadId, title);
      if (!shouldNotify(preferences, status, focused, child)) return;
      if (approval) {
        const details =
          event.type === "commandApprovalRequested"
            ? event.command
            : messages.changedPaths(event.changes.map((change) => change.path));
        try {
          deliver(
            messages.systemTitle(title),
            [event.reason, details].filter(Boolean).join("\n"),
            !preferences.sound,
            entry.id,
            preferences.alternateSound,
          );
        } catch {
          /* The chat card remains actionable. */
        }
        return;
      }
      deliverStatus(entry, focused, status === "completed");
    },
  };
}
