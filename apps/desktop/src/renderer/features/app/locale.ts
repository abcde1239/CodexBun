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
});

export const threadPinMenu = selectMessages({
  "zh-CN": {
    unpin: "取消置顶",
    pin: "置顶",
    pinThread: "置顶会话",
    pinChat: "置顶聊天",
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
});
