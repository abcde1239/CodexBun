import type { ResponseStatus } from "@codexbun/mobile-protocol/notifications";

import { savedLocale, type Locale } from "./localePreference.ts";
export { saveLocale, savedLocale, languageOptions, type Locale } from "./localePreference.ts";

// Catalogs are selected once, including those used by background notifications.
export const locale = savedLocale();

// Only untranslated catalogs fall back; a translation must implement all keys.
export function selectMessages<T>(
  catalog: { "zh-CN": T } & Partial<Record<Exclude<Locale, "zh-CN">, NoInfer<T>>>,
  language: Locale = locale,
): T {
  return catalog[language] ?? catalog["zh-CN"];
}

export const commonMessages = selectMessages({
  "en-US": {
    productName: "CodexBun",
    you: "You",
    noMessages: "No messages yet",
    image: "Image",
    resourceKinds: { skills: "Skills", apps: "Apps", plugins: "Plugins" },
  },
  "ja-JP": {
    productName: "CodexBun",
    you: "あなた",
    noMessages: "メッセージはまだありません",
    image: "画像",
    resourceKinds: { skills: "スキル", apps: "アプリ", plugins: "プラグイン" },
  },
  "zh-CN": {
    productName: "CodexBun",
    you: "你",
    noMessages: "暂无消息",
    image: "图片",
    resourceKinds: { skills: "技能", apps: "应用", plugins: "插件" },
  },
});

const notificationMessages = selectMessages({
  "en-US": {
    titles: {
      completed: "Response ready",
      commandApproval: "Allow this command?",
      fileApproval: "Allow these file changes?",
      question: "Your input is needed",
      failed: "Request failed",
      interrupted: "Response interrupted",
      unknown: "Response status unconfirmed",
    },
    subagentTitle: (title: string) => `Subagent · ${title}`,
  },
  "ja-JP": {
    titles: {
      completed: "回答が完了しました",
      commandApproval: "このコマンドの実行を許可しますか？",
      fileApproval: "ファイルの変更を許可しますか？",
      question: "入力が必要です",
      failed: "リクエストに失敗しました",
      interrupted: "回答が中断されました",
      unknown: "回答の状態を確認できません",
    },
    subagentTitle: (title: string) => `サブエージェント · ${title}`,
  },
  "zh-CN": {
    titles: {
      completed: "回复已完成",
      commandApproval: "允许执行这条命令吗？",
      fileApproval: "允许本次文件变更吗？",
      question: "会话需要你的处理",
      failed: "请求失败",
      interrupted: "回复已中断",
      unknown: "回复状态待核实",
    } satisfies Record<ResponseStatus, string>,
    subagentTitle: (title: string) => `子代理 · ${title}`,
  },
});

export function notificationTitle(status: ResponseStatus, subagent = false) {
  const title = notificationMessages.titles[status];
  return subagent ? notificationMessages.subagentTitle(title) : title;
}
