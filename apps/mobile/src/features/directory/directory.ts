import { selectMessages } from "@codexbun/presentation/locale";

export const directoryMessages = selectMessages({
  "en-US": {
    clearSearch: "Clear search",
    cachedAfterRefreshFailed: "Couldn't refresh. Showing the previous list.",
    retry: "Retry",
    connectionHint:
      "Check your phone's connection and make sure your computer and its cross-device service are running.",
    loadingProjects: "Loading projects…",
    loadingThreads: "Loading conversations…",
    noMatchesHint: "Try a shorter search or clear the search to see everything.",
    project: {
      search: "Search projects",
      loadFailed: "Couldn't load projects",
      noMatches: "No matching projects",
      empty: "No projects yet",
      emptyHint: "Open a project on your computer, then come back and refresh.",
    },
    thread: {
      search: "Search conversations",
      loadFailed: "Couldn't load conversations",
      noMatches: "No matching conversations",
      empty: "No conversations yet",
      emptyHint: "Open a conversation on your computer, then come back and refresh.",
    },
  },
  "ja-JP": {
    clearSearch: "検索をクリア",
    cachedAfterRefreshFailed: "更新できなかったため、前回の一覧を表示しています。",
    retry: "再試行",
    connectionHint:
      "スマートフォンの通信環境と、PC およびデバイス間接続サービスの起動状態を確認してください。",
    loadingProjects: "プロジェクトを読み込み中…",
    loadingThreads: "会話を読み込み中…",
    noMatchesHint: "短いキーワードで検索するか、検索をクリアしてすべて表示してください。",
    project: {
      search: "プロジェクトを検索",
      loadFailed: "プロジェクトを読み込めませんでした",
      noMatches: "一致するプロジェクトはありません",
      empty: "プロジェクトはまだありません",
      emptyHint: "PC でプロジェクトを開いてから、この画面に戻って更新してください。",
    },
    thread: {
      search: "会話を検索",
      loadFailed: "会話を読み込めませんでした",
      noMatches: "一致する会話はありません",
      empty: "会話はまだありません",
      emptyHint: "PC で会話を開いてから、この画面に戻って更新してください。",
    },
  },
  "zh-CN": {
    clearSearch: "清除搜索",
    cachedAfterRefreshFailed: "刷新失败，显示上次列表",
    retry: "重试",
    connectionHint: "请确认手机网络可用，且电脑和跨端服务已打开。",
    loadingProjects: "正在读取项目…",
    loadingThreads: "正在读取会话…",
    noMatchesHint: "试试更短的关键词，或清除搜索查看全部。",
    project: {
      search: "搜索项目",
      loadFailed: "未能读取项目",
      noMatches: "没有匹配的项目",
      empty: "暂无项目",
      emptyHint: "在电脑端打开一个项目后回来刷新。",
    },
    thread: {
      search: "搜索会话",
      loadFailed: "未能读取会话",
      noMatches: "没有匹配的会话",
      empty: "暂无会话",
      emptyHint: "在电脑端打开一个会话后回来刷新。",
    },
  },
});
