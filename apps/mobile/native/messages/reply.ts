import { selectMessages } from "@codexbun/presentation/locale";

export const replyMessages = selectMessages({
  "zh-CN": {
    pending: "正在处理请求",
    completed: "回复已完成",
    interrupted: "你已停止",
    failed: "回复失败",
    unknown: "回复结果待核实",
    recoveringUnreadableReceipt: "无法读取发送回执，正在重新核对。",
    notSentDisconnected: "连接未建立，消息尚未发送。",
    recoveringDisconnectedReceipt: "无法连接电脑，正在恢复回执。",
    invalidReply: "回复格式无效，请核对桌面历史。",
    checkingSharing: "正在重新确认会话共享。",
    sharingUnconfirmed: "无法确认会话共享，请核对连接和权限后刷新。",
    replyUntrackable: "无法跟踪这条回复。请刷新会话记录并检查配对权限。",
    recoveringInterruptedStream: "流连接已断开，正在恢复回执，不会重发消息。",
  },
});
