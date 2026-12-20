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
  "en-US": {
    copyVisibleText: "Copy displayed text",
    copyMessage: "Copy message",
    copyReply: "Copy response",
    image: "Image",
    copyCode: "Copy this code",
    selectText: "Select text",
    suggestedPlan: "Suggested plan",
    partialSync: "Showing only synced content",
    editMessage: "Edit message",
    copied: "Copied",
    copyFailed: "Couldn't copy",
    messageActions: "More actions",
    cancel: "Cancel",
    viewImage: "View image",
    showUrl: "Show URL",
    hideUrl: "Hide URL",
    openUrl: "Open URL",
    copyUrl: "Copy URL",
    openUrlFailed: "Couldn't open the URL. You can copy it and open it in a browser.",
    showPath: "Show file path",
    hidePath: "Hide file path",
    copyPath: "Copy file path",
    previewFile: "Preview file",
    backToLatest: "Jump to latest",
    backToLatestWithArrow: "↓ Jump to latest",
    footnote: (number: number | string) => `Footnote ${number}`,
    answeredQuestions: (count: number) =>
      `${count} ${count === 1 ? "question" : "questions"} answered`,
    duration: (ms: number) => {
      if (ms < 1000) return `Elapsed: ${ms} ms`;
      const s = Math.floor(ms / 1000),
        m = Math.floor(s / 60),
        h = Math.floor(m / 60);
      return (
        "Elapsed: " +
        [h && `${h}h`, m % 60 && `${m % 60}m`, s % 60 && `${s % 60}s`].filter(Boolean).join(" ")
      );
    },
    checkTitle: (label: string, outcome: CheckOutcome) => {
      const outcomes: Record<CheckOutcome, string> = {
        passed: "Passed",
        failed: "Failed",
        declined: "Declined",
        cancelled: "Canceled",
        notRun: "Not run",
        unknown: "Unknown result",
      };
      return `Project check: ${label} · ${outcomes[outcome]}`;
    },
    checkFreshness: (freshness: CheckResult["freshness"]): string =>
      freshness === "changedAfter"
        ? "Changes made since the check"
        : "Current applicability unknown",
    checkCounts: ({ passed, failed, skipped }: CheckCounts) =>
      `Passed: ${passed} · Failed: ${failed} · Skipped: ${skipped}`,
    checkScope: (scope: readonly string[]) => `Declared scope: ${scope.join(", ")}`,
    commandCount: (count: number) => `${count} ${count === 1 ? "command" : "commands"}`,
    toolActivityCount: (count: number) =>
      `${count} tool ${count === 1 ? "activity" : "activities"}`,
    attachmentPreparation: (value: MobileAttachmentPreparation) => {
      switch (value.kind) {
        case "body":
          return "Attachment content prepared";
        case "reference":
          return "Only the file reference was prepared";
        case "unavailable":
          return "Couldn't prepare the attachment content";
        case "excerpt":
          return value.range.kind === "xlsx"
            ? `Excerpt from worksheet ${value.range.sheet} prepared`
            : `Excerpt from page ${value.range.page} prepared`;
      }
    },
    openAttachment: (image: boolean, name: string) =>
      `${image ? "View image" : "Preview file"}: ${name}`,
  },
  "ja-JP": {
    copyVisibleText: "表示されている内容をコピー",
    copyMessage: "メッセージをコピー",
    copyReply: "回答をコピー",
    image: "画像",
    copyCode: "このコードをコピー",
    selectText: "テキストを選択",
    suggestedPlan: "提案されたプラン",
    partialSync: "同期済みの内容のみ表示",
    editMessage: "メッセージを編集",
    copied: "コピーしました",
    copyFailed: "コピーできませんでした",
    messageActions: "その他の操作",
    cancel: "キャンセル",
    viewImage: "画像を表示",
    showUrl: "URL を表示",
    hideUrl: "URL を非表示",
    openUrl: "URL を開く",
    copyUrl: "URL をコピー",
    openUrlFailed: "URL を開けませんでした。URL をコピーしてブラウザーで開けます。",
    showPath: "ファイルパスを表示",
    hidePath: "ファイルパスを非表示",
    copyPath: "ファイルパスをコピー",
    previewFile: "ファイルをプレビュー",
    backToLatest: "最新のメッセージへ移動",
    backToLatestWithArrow: "↓ 最新のメッセージへ移動",
    footnote: (number: number | string) => `脚注 ${number}`,
    answeredQuestions: (count: number) => `${count} 件の質問に回答済み`,
    duration: (ms: number) => {
      if (ms < 1000) return `所要時間：${ms}ミリ秒`;
      const s = Math.floor(ms / 1000),
        m = Math.floor(s / 60),
        h = Math.floor(m / 60);
      return (
        "所要時間：" +
        [h && `${h}時間`, m % 60 && `${m % 60}分`, s % 60 && `${s % 60}秒`].filter(Boolean).join("")
      );
    },
    checkTitle: (label: string, outcome: CheckOutcome) => {
      const outcomes: Record<CheckOutcome, string> = {
        passed: "合格",
        failed: "失敗",
        declined: "拒否済み",
        cancelled: "キャンセル済み",
        notRun: "未実行",
        unknown: "結果不明",
      };
      return `プロジェクトのチェック：${label} · ${outcomes[outcome]}`;
    },
    checkFreshness: (freshness: CheckResult["freshness"]): string =>
      freshness === "changedAfter" ? "チェック後に変更あり" : "現在も結果が有効かは不明",
    checkCounts: ({ passed, failed, skipped }: CheckCounts) =>
      `合格 ${passed} · 失敗 ${failed} · スキップ ${skipped}`,
    checkScope: (scope: readonly string[]) => `申告された範囲：${scope.join("、")}`,
    commandCount: (count: number) => `コマンド ${count} 件`,
    toolActivityCount: (count: number) => `ツールの操作 ${count} 件`,
    attachmentPreparation: (value: MobileAttachmentPreparation) => {
      switch (value.kind) {
        case "body":
          return "添付ファイルの本文を準備しました";
        case "reference":
          return "ファイルの参照のみ準備しました";
        case "unavailable":
          return "添付ファイルの本文を準備できませんでした";
        case "excerpt":
          return value.range.kind === "xlsx"
            ? `${value.range.sheet} 番目のワークシートの抜粋を準備しました`
            : `${value.range.page} ページ目の抜粋を準備しました`;
      }
    },
    openAttachment: (image: boolean, name: string) =>
      `${image ? "画像を表示" : "ファイルをプレビュー"}：${name}`,
  },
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
    checkFreshness: (freshness: CheckResult["freshness"]): string =>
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
