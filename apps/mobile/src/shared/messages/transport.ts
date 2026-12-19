import { selectMessages } from "@codexbun/presentation/locale";

export const transportMessages = selectMessages({
  "zh-CN": {
    sendInProgress: "此会话已有发送请求。",
    protocolMismatch: "手机与电脑的跨端协议没有兼容版本，请更新其中一端后重试。",
  },
});
