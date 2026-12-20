import { selectMessages } from "@codexbun/presentation/locale";

export const transportMessages = selectMessages({
  "en-US": {
    sendInProgress: "A send request is already in progress for this thread.",
    protocolMismatch:
      "This device and the computer don't support a common protocol version. Update the app on either device and try again.",
  },
  "ja-JP": {
    sendInProgress: "このスレッドではすでに別の送信リクエストを処理中です。",
    protocolMismatch:
      "この端末と PC で互換性のある通信プロトコルのバージョンがありません。どちらか一方のアプリを更新してから、もう一度お試しください。",
  },
  "zh-CN": {
    sendInProgress: "此会话已有发送请求。",
    protocolMismatch: "手机与电脑的跨端协议没有兼容版本，请更新其中一端后重试。",
  },
});
