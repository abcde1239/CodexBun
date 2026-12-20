import type { WindowCommandId } from "./utils/windowCommands";
import { createElement, Fragment, type ReactNode } from "react";
import { selectMessages } from "@codexbun/presentation/locale";

export const applicationMenu = selectMessages({
  "zh-CN": {
    menu: "应用菜单",
    titles: { file: "文件", edit: "编辑", view: "视图", help: "帮助" },
    closeWindow: "关闭窗口",
    copy: "复制",
    selectAll: "全选",
    copyFailed: "未能复制选中的文字。",
    commandFailed: (label: string) => `未能执行「${label}」，请重试。`,
  },
  "en-US": {
    menu: "Application menu",
    titles: { file: "File", edit: "Edit", view: "View", help: "Help" },
    closeWindow: "Close Window",
    copy: "Copy",
    selectAll: "Select All",
    copyFailed: "Couldn't copy the selected text.",
    commandFailed: (label: string) => `Couldn't run “${label}”. Try again.`,
  },
  "ja-JP": {
    menu: "アプリケーションメニュー",
    titles: { file: "ファイル", edit: "編集", view: "表示", help: "ヘルプ" },
    closeWindow: "ウィンドウを閉じる",
    copy: "コピー",
    selectAll: "すべて選択",
    copyFailed: "選択したテキストをコピーできませんでした。",
    commandFailed: (label: string) =>
      `「${label}」を実行できませんでした。もう一度お試しください。`,
  },
});

export const sidebarActivity = selectMessages({
  "zh-CN": {
    activity: "查看活动",
    unreadActivity: (count: number) => `查看活动，${count} 个未读会话`,
    conversationActivity: "会话活动",
    untitled: "未命名会话",
    runningThread: "进行中的会话",
    priority: "优先事项",
    earlier: "更早",
    today: "今天",
    yesterday: "昨天",
    onlyUnread: "仅显示未读活动",
    noUnread: "暂无未读活动",
    running: "会话运行中",
    unread: "未读",
  },
  "en-US": {
    activity: "View activity",
    unreadActivity: (count: number) =>
      `View activity, ${count} unread conversation${count === 1 ? "" : "s"}`,
    conversationActivity: "Conversation activity",
    untitled: "Untitled conversation",
    runningThread: "Conversation in progress",
    priority: "Priority",
    earlier: "Earlier",
    today: "Today",
    yesterday: "Yesterday",
    onlyUnread: "Show only unread activity",
    noUnread: "No unread activity",
    running: "In progress",
    unread: "Unread",
  },
  "ja-JP": {
    activity: "アクティビティを表示",
    unreadActivity: (count: number) => `アクティビティを表示（未読の会話 ${count} 件）`,
    conversationActivity: "会話のアクティビティ",
    untitled: "無題の会話",
    runningThread: "処理中の会話",
    priority: "優先項目",
    earlier: "それ以前",
    today: "今日",
    yesterday: "昨日",
    onlyUnread: "未読のアクティビティのみ表示",
    noUnread: "未読のアクティビティはありません",
    running: "処理中",
    unread: "未読",
  },
});

export const threadPinMenu = selectMessages({
  "zh-CN": {
    unpin: "取消置顶",
    pin: "置顶",
    pinThread: "置顶会话",
    pinChat: "置顶聊天",
  },
  "en-US": {
    unpin: "Unpin",
    pin: "Pin",
    pinThread: "Pin conversation",
    pinChat: "Pin chat",
  },
  "ja-JP": {
    unpin: "ピン留めを解除",
    pin: "ピン留め",
    pinThread: "会話をピン留め",
    pinChat: "チャットをピン留め",
  },
});

export const threadActions = selectMessages({
  "zh-CN": {
    headings: {
      rename: "重命名会话",
      archive: "归档会话",
      restore: "恢复会话",
      delete: "永久删除",
    },
    locked: "暂时无法更新会话，请稍后重试。",
    updateFailed: "无法更新会话，请刷新列表后重试。",
    confirmation: {
      delete: (title: ReactNode) =>
        createElement(Fragment, null, "永久删除「", title, "」及其子会话记录？此操作无法撤销。"),
      archive: (title: ReactNode) =>
        createElement(Fragment, null, "归档「", title, "」？可在设置中心的「已归档会话」中恢复。"),
      restore: (title: ReactNode) =>
        createElement(Fragment, null, "将「", title, "」恢复到项目列表？"),
    },
    confirm: { delete: "确认永久删除", archive: "确认归档", restore: "恢复到项目列表" },
    cancel: "取消",
    restore: "恢复",
    restoreThread: (title: string) => `恢复会话：${title}`,
    rename: "重命名",
    archive: "归档",
    branchHere: "在此项目中创建分支",
    branchFailed: "无法创建分支。",
    chatTitle: "聊天标题",
    enterTitle: "请输入聊天标题。",
  },
  "en-US": {
    headings: {
      rename: "Rename conversation",
      archive: "Archive conversation",
      restore: "Restore conversation",
      delete: "Delete permanently",
    },
    locked: "This conversation can't be updated right now. Try again later.",
    updateFailed: "Couldn't update the conversation. Refresh the list and try again.",
    confirmation: {
      delete: (title: ReactNode) =>
        createElement(
          Fragment,
          null,
          "Permanently delete “",
          title,
          "” and the history of its child conversations? This can't be undone.",
        ),
      archive: (title: ReactNode) =>
        createElement(
          Fragment,
          null,
          "Archive “",
          title,
          "”? You can restore it from Archived conversations in Settings.",
        ),
      restore: (title: ReactNode) =>
        createElement(Fragment, null, "Restore “", title, "” to the project list?"),
    },
    confirm: {
      delete: "Delete permanently",
      archive: "Archive",
      restore: "Restore to project list",
    },
    cancel: "Cancel",
    restore: "Restore",
    restoreThread: (title: string) => `Restore conversation: ${title}`,
    rename: "Rename",
    archive: "Archive",
    branchHere: "Fork in this project",
    branchFailed: "Couldn't fork the conversation.",
    chatTitle: "Chat title",
    enterTitle: "Enter a chat title.",
  },
  "ja-JP": {
    headings: {
      rename: "会話の名前を変更",
      archive: "会話をアーカイブ",
      restore: "会話を復元",
      delete: "完全に削除",
    },
    locked: "現在、この会話を更新できません。しばらくしてからもう一度お試しください。",
    updateFailed: "会話を更新できませんでした。一覧を更新してからもう一度お試しください。",
    confirmation: {
      delete: (title: ReactNode) =>
        createElement(
          Fragment,
          null,
          "「",
          title,
          "」とその子会話の履歴を完全に削除しますか？この操作は取り消せません。",
        ),
      archive: (title: ReactNode) =>
        createElement(
          Fragment,
          null,
          "「",
          title,
          "」をアーカイブしますか？設定の「アーカイブ済みの会話」から復元できます。",
        ),
      restore: (title: ReactNode) =>
        createElement(Fragment, null, "「", title, "」をプロジェクト一覧に戻しますか？"),
    },
    confirm: { delete: "完全に削除", archive: "アーカイブする", restore: "プロジェクト一覧に戻す" },
    cancel: "キャンセル",
    restore: "復元",
    restoreThread: (title: string) => `会話を復元：${title}`,
    rename: "名前を変更",
    archive: "アーカイブ",
    branchHere: "このプロジェクト内で会話を分岐",
    branchFailed: "会話を分岐できませんでした。",
    chatTitle: "チャットのタイトル",
    enterTitle: "チャットのタイトルを入力してください。",
  },
});

export const windowCommandLabels = selectMessages({
  "zh-CN": {
    newChat: "新建聊天",
    openFolder: "打开文件夹…",
    openSettings: "设置…",
    goBack: "后退",
    goForward: "前进",
    openActivity: "查看活动",
    openHelp: "快捷键",
  } satisfies Record<WindowCommandId, string>,
  "en-US": {
    newChat: "New Chat",
    openFolder: "Open Folder…",
    openSettings: "Settings…",
    goBack: "Back",
    goForward: "Forward",
    openActivity: "View Activity",
    openHelp: "Keyboard Shortcuts",
  } satisfies Record<WindowCommandId, string>,
  "ja-JP": {
    newChat: "新しいチャット",
    openFolder: "フォルダーを開く…",
    openSettings: "設定…",
    goBack: "戻る",
    goForward: "進む",
    openActivity: "アクティビティを表示",
    openHelp: "キーボードショートカット",
  } satisfies Record<WindowCommandId, string>,
});
