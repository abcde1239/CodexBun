import { createElement, Fragment, type ReactNode } from "react";
import { selectMessages } from "@codexbun/presentation/locale";

export const queuedMessages = selectMessages({
  "zh-CN": {
    actions: {
      edit: "编辑",
      save: "保存",
      discard: "放弃编辑",
      send: "发送",
      more: "更多队列操作",
    },
    sending: "正在发送…",
    updating: "正在更新…",
    unsent: "未发送",
    unsentUnconfirmed: "未发送 · 仅当前窗口保留",
    queueing: "正在排队…",
    unavailable: "暂不可用",
    moveUp: "上移",
    moveDown: "下移",
    alreadyFirst: "已在首位",
    alreadyLast: "已在末位",
    cancel: "取消排队",
    remove: "移除",
    content: "消息内容",
    imageCount: (count: number) => `（${count} 张图片）`,
    menu: "排队消息操作",
    region: "排队消息",
    totalLabel: (count: number) => `排队消息：${count} 条`,
    total: (count: number) => `排队消息 · ${count}`,
    allPaused: "队列已暂停，可手动发送。",
    partlyPaused: (count: number) => `${count} 条已暂停，可手动发送。`,
  },
});

export const threadSummary = selectMessages({
  "zh-CN": {
    summary: "会话摘要",
    childPrompt: "子会话首条消息",
    changes: "更改",
    readingChanges: "正在读取项目更改…",
    stagedLines: (added: number, removed: number) => `已暂存：新增 ${added} 行，删除 ${removed} 行`,
    stagedLinesHelp: "已暂存文本相对 HEAD 的行数（首次提交前相对空树）",
    changesFailed: "暂时无法读取项目更改。",
    empty: "暂无摘要内容。",
    outputs: "输出内容",
    sideChat: "侧边聊天",
    subagents: "子智能体",
    sources: "来源",
    addAttachment: "添加附件到输入框",
    imageCount: (count: string) => `图片附件 · ${count} 张`,
    mcp: { prefix: "MCP 服务： ", description: (name: string) => `MCP 服务：${name}` },
    commandFile: {
      prefix: "命令读取目标： ",
      description: (name: string) => `命令读取目标：${name}`,
    },
    collapseSources: "收起来源",
    showAllSources: "查看全部",
  },
});

export const computerApproval = selectMessages({
  "zh-CN": {
    kind: "电脑任务",
    heading: "允许电脑操作？",
    target: (target: ReactNode) => createElement(Fragment, null, "目标：", target),
    capabilities: (capabilities: string) => `能力：${capabilities}`,
    recipient: (recipient: ReactNode) => createElement(Fragment, null, "接收方：", recipient),
    purpose: (purpose: ReactNode) => createElement(Fragment, null, "用途：", purpose),
    details: "操作详情",
    moreScopes: "更多范围",
    chatScope: "只适用于本聊天的同一目标及能力；后续回合仍须选择 @Computer。",
    sessionScope: "同一会话和接收方内有效；下次仍须选择 @Computer。",
    declineAndStop: "拒绝并停止",
    expired: "审批已过期。",
  },
});

export const approvalCard = selectMessages({
  "zh-CN": {
    fullCommand: "完整命令",
    collapseCommand: "收起命令",
    expandCommand: "展开命令",
    filePreview: "待审批的文件变更",
    details: "操作详情",
    noFileDetails: "引擎尚未提供文件明细",
    openDetails: "详情",
    closeDetails: "关闭详情",
    fileScope: "仅允许本次文件变更。引擎可能在沙箱外应用上列变更。",
    plugin: "插件审批",
    host: "操作审批",
    terminal: "终端",
    fileChange: "文件变更",
    allowCommand: "允许 CodexBun 执行这条命令吗？",
    allowFile: "是否允许本次文件变更？",
    reason: "请求原因",
    decline: "拒绝",
    allowPlugin: "允许此次",
    allowOnce: "允许一次",
    chooseScope: "选择批准范围",
    scope: "批准范围",
    allowSimilar: "允许类似命令",
    allowSession: "允许该会话",
    cwdPrefix: "工作目录：",
    submitting: "正在提交决定…",
    viewDetails: (title: string) => `查看${title}`,
    fileCount: (count: number) => `共 ${count} 个文件`,
    cwd: (path: string) => `工作目录：${path}`,
    error: (detail: string) => `未能确认审批结果。${detail}`,
  },
});

export const turnStatus = selectMessages({
  "zh-CN": {
    stopped: "你已停止",
    stoppedAfter: (duration: string) => `你已停止，已用时 ${duration}`,
    stopping: "正在停止回复…",
    waitingForAnswer: "等待回答问题",
    waitingForPlanAnswer: "等待回答计划问题",
    waitingForCommandApproval: "等待命令审批",
    waitingForFileApproval: "等待文件变更审批",
    processing: "正在思考",
  },
});
