import type { ResponseStatus } from "@codexbun/mobile-protocol/notifications";

export const locale = "zh-CN";

export function selectMessages<const Catalog extends Record<typeof locale, unknown>>(
  catalog: Catalog,
): Catalog[typeof locale] {
  return catalog[locale];
}

export const commonMessages = selectMessages({
  "zh-CN": {
    productName: "CodexBun",
    you: "你",
    noMessages: "暂无消息",
    image: "图片",
    resourceKinds: { skills: "技能", apps: "应用", plugins: "插件" },
  },
});

const notificationMessages = selectMessages({
  "zh-CN": {
    titles: {
      completed: "回复已完成",
      commandApproval: "允许执行这条命令吗？",
      fileApproval: "允许本次文件变更吗？",
      question: "会话需要你的处理",
      failed: "请求失败",
      interrupted: "回复已中断",
      unknown: "回复状态待核实",
    } satisfies Record<ResponseStatus, string>,
    subagentTitle: (title: string) => `子代理 · ${title}`,
  },
});

export function notificationTitle(status: ResponseStatus, subagent = false) {
  const title = notificationMessages.titles[status];
  return subagent ? notificationMessages.subagentTitle(title) : title;
}
