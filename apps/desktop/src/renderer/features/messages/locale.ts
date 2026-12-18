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
});
