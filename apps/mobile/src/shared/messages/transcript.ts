import type { MobileAttachmentPreparation } from "@codexbun/mobile-protocol/chats";
import { selectMessages } from "@codexbun/presentation/locale";
import type { CheckCounts, CheckOutcome, CheckResult } from "@codexbun/mobile-protocol/checks";

const checkOutcomes: Record<CheckOutcome, string> = {
  passed: "通过",
  failed: "失败",
  declined: "已拒绝",
  cancelled: "已取消",
  notRun: "未运行",
  unknown: "结果未知",
};

export const transcriptMessages = selectMessages({
  "zh-CN": {
    copyVisibleText: "复制已显示内容",
    copyMessage: "复制消息",
    copyReply: "复制回复",
    image: "图片",
    copyCode: "复制这段代码",
    selectText: "选择文本",
    suggestedPlan: "建议计划",
    partialSync: "仅显示已同步部分",
    editMessage: "编辑消息",
    copied: "已复制",
    copyFailed: "复制失败",
    messageActions: "更多操作",
    cancel: "取消",
    viewImage: "查看图片",
    showUrl: "查看网址",
    hideUrl: "收起网址",
    openUrl: "打开网址",
    copyUrl: "复制网址",
    openUrlFailed: "无法打开网址，可复制后在浏览器中打开",
    showPath: "显示文件路径",
    hidePath: "收起文件路径",
    copyPath: "复制文件路径",
    previewFile: "预览文件",
    backToLatest: "回到最新",
    backToLatestWithArrow: "↓ 回到最新",
    footnote: (number: number | string) => `脚注 ${number}`,
    answeredQuestions: (count: number) => `已回答 ${count} 个问题`,
    duration: (ms: number) => {
      if (ms < 1000) return `用时 ${ms}ms`;
      const s = Math.floor(ms / 1000),
        m = Math.floor(s / 60),
        h = Math.floor(m / 60);
      return (
        "用时 " +
        [h && `${h}h`, m % 60 && `${m % 60}m`, s % 60 && `${s % 60}s`].filter(Boolean).join(" ")
      );
    },
    checkTitle: (label: string, outcome: CheckOutcome) =>
      `项目检查：${label} · ${checkOutcomes[outcome]}`,
    checkFreshness: (freshness: CheckResult["freshness"]) =>
      freshness === "changedAfter" ? "检查后有改动" : "当前适用性未知",
    checkCounts: ({ passed, failed, skipped }: CheckCounts) =>
      `通过 ${passed} · 失败 ${failed} · 跳过 ${skipped}`,
    checkScope: (scope: readonly string[]) => `声明范围：${scope.join("、")}`,
    commandCount: (count: number) => `${count} 条命令`,
    toolActivityCount: (count: number) => `${count} 项工具活动`,
    attachmentPreparation: (value: MobileAttachmentPreparation) => {
      switch (value.kind) {
        case "body":
          return "已准备正文";
        case "reference":
          return "仅准备文件引用";
        case "unavailable":
          return "未能准备附件正文";
        case "excerpt":
          return value.range.kind === "xlsx"
            ? `已准备第 ${value.range.sheet} 个工作表的节选`
            : `已准备第 ${value.range.page} 页的节选`;
      }
    },
    openAttachment: (image: boolean, name: string) => `${image ? "查看图片" : "预览文件"} ${name}`,
  },
});
