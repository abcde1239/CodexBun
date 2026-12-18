import { selectMessages } from "@codexbun/presentation/locale";

export const directoryMessages = selectMessages({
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
