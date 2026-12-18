import type {
  ComputerApprovalCapability,
  ComputerApprovalScope,
} from "@codexbun/mobile-protocol/computerApproval";
import { selectMessages } from "./locale.ts";

export const presentationMessages = selectMessages({
  "zh-CN": {
    commandStatuses: {
      running: "执行中",
      completed: "已完成",
      failed: "执行失败",
      declined: "已拒绝",
      notStarted: "命令未启动",
      unknown: "结果未知",
    },
    commandFallback: "执行命令",
    collaborationActions: {
      spawnAgent: "创建子智能体",
      sendInput: "向子智能体发送输入",
      resumeAgent: "恢复子智能体",
      wait: "等待子智能体",
      closeAgent: "关闭子智能体",
      sendMessage: "向子智能体发送消息",
      followupTask: "追加子智能体任务",
      interruptAgent: "中断子智能体",
      listAgents: "列出子智能体",
    },
    fileLink: {
      unsupported: "不支持此文件路径",
      outsideProject: "文件不在当前项目内",
      crossesProjectDirectory: "文件链接不能跨越项目目录",
    },
    computerApproval: {
      capabilities: {
        "discover-apps": "查找应用名称",
        "discover-titles": "查看候选窗口标题",
        read: "读取可见文字和控件",
        screenshot: "截取画面并发送给模型",
        page: "在已核验区域翻页",
        navigate: "在已核验区域导航",
        launch: "启动应用",
        focus: "切换窗口到前台",
        draft: "填写草稿",
        submit: "对外发送或提交",
      } satisfies Record<ComputerApprovalCapability, string>,
      buttons: {
        chat: "在本聊天允许",
        session: "本会话允许",
        once: "仅这一次",
        task: "允许本次任务",
      } satisfies Record<ComputerApprovalScope, string>,
      scopes: {
        chat: "本聊天",
        session: "本会话",
        task: "本次任务",
        once: "仅这一次",
      } satisfies Record<ComputerApprovalScope, string>,
      approved: (scope: string) => `电脑审批 · 已批准（${scope}）`,
      declined: "电脑审批 · 已拒绝并停止",
      target: (target: string) => `目标：${target}`,
      capabilityList: (capabilities: readonly string[]) => capabilities.join("、"),
      capabilitySummary: (capabilities: readonly string[]) => `能力：${capabilities.join("、")}`,
      recipient: (recipient: string) => `接收方：${recipient}`,
      receipt: (parts: readonly string[]) => parts.join(" · "),
    },
  },
});
