import { selectMessages } from "@codexbun/presentation/locale";

export const markdownReader = selectMessages({
  "zh-CN": {
    blocks: {
      table: { heading: "表格", copy: "复制表格", expand: "全屏查看表格" },
      code: { heading: "代码", copy: "复制代码", expand: "全屏查看代码" },
    },
    feedback: { copied: "已复制", failed: "复制失败，请手动选择内容复制" },
    closeReader: "退出全屏查看",
  },
  "en-US": {
    blocks: {
      table: { heading: "Table", copy: "Copy table", expand: "View table full screen" },
      code: { heading: "Code", copy: "Copy code", expand: "View code full screen" },
    },
    feedback: {
      copied: "Copied",
      failed: "Couldn't copy. Select the content and copy it manually.",
    },
    closeReader: "Exit full screen",
  },
  "ja-JP": {
    blocks: {
      table: { heading: "表", copy: "表をコピー", expand: "表を全画面で表示" },
      code: { heading: "コード", copy: "コードをコピー", expand: "コードを全画面で表示" },
    },
    feedback: {
      copied: "コピーしました",
      failed: "コピーできませんでした。内容を選択してコピーしてください。",
    },
    closeReader: "全画面表示を終了",
  },
});
