import { selectMessages } from "@codexbun/presentation/locale";

export const replyMessages = selectMessages({
  "en-US": {
    pending: "Processing request",
    completed: "Response complete",
    interrupted: "You stopped the response",
    failed: "Response failed",
    unknown: "Response outcome unconfirmed",
    recoveringUnreadableReceipt: "Couldn't read the send receipt. Checking again.",
    notSentDisconnected: "No connection was established. The message hasn't been sent.",
    recoveringDisconnectedReceipt: "Couldn't connect to the computer. Recovering the send receipt.",
    invalidReply: "Invalid response format. Check the thread history on the computer.",
    checkingSharing: "Checking thread sharing again.",
    sharingUnconfirmed:
      "Couldn't confirm that the thread is shared. Check the connection and permissions, then refresh.",
    replyUntrackable:
      "Can't track this response. Refresh the thread history and check your pairing permissions.",
    recoveringInterruptedStream:
      "The stream disconnected. Recovering the send receipt without resending the message.",
  },
  "ja-JP": {
    pending: "リクエストを処理中",
    completed: "回答が完了しました",
    interrupted: "回答を停止しました",
    failed: "回答に失敗しました",
    unknown: "回答結果は未確認",
    recoveringUnreadableReceipt: "送信記録を読み込めなかったため、再確認しています。",
    notSentDisconnected: "接続できなかったため、メッセージはまだ送信されていません。",
    recoveringDisconnectedReceipt: "PC に接続できません。送信記録を復元しています。",
    invalidReply: "回答の形式が無効です。PC 側でスレッドの履歴を確認してください。",
    checkingSharing: "スレッドの共有状態を再確認しています。",
    sharingUnconfirmed:
      "スレッドの共有状態を確認できませんでした。接続と権限を確認してから更新してください。",
    replyUntrackable:
      "この回答を追跡できません。スレッドの履歴を更新し、ペアリングの権限を確認してください。",
    recoveringInterruptedStream:
      "ストリーミング接続が切断されました。メッセージは再送信せず、送信記録を復元しています。",
  },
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
