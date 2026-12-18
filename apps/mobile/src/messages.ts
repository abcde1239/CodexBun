import type { State } from "@codexbun/mobile-protocol";
import { selectMessages } from "@codexbun/presentation/locale";

export const turnStatusMessages = selectMessages({
  "zh-CN": {
    states: {
      running: "运行中",
      awaitingApproval: "等待审批 · 请回电脑处理",
      completed: "已完成",
      interrupted: "已中断",
      failed: "失败",
      unknown: "结果未知 · 请回电脑核对",
    } satisfies Record<State, string>,
    accessRevoked: "无权查看或凭据已撤销，请向电脑端确认。",
    waitingForHostWithSnapshot: "中转等待主机重连 · 以下是最近一次状态",
    waitingForShare: "中转已连接 · 等待主机分享回合",
    shareChanged: "分享已更换，请重新确认只读凭据。",
    waitingForSyncWithSnapshot: "等待主机同步 · 以下是最近一次状态",
    hostOnline: "主机在线",
    hostOfflineWithSnapshot: "主机离线 · 以下是最近一次状态",
    retryingConnection: "无法连接中转 · 正在重试",
    relayOfflineWithSnapshot: "无法连接中转 · 以下是最近一次状态",
    secureContextRequired: "请通过 HTTPS 或本机回环地址连接。",
    connecting: "正在连接中转…",
    disconnected: "已断开查看，本页已清除凭据。",
    offline: "手机网络已断开 · 等待重新连接",
  },
});
