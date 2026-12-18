import { renderToStaticMarkup } from "react-dom/server";
import { test, expect } from "vite-plus/test";
import { FileChangeCard } from "@renderer/features/threads/components/review/FileChangeCard";
import type { FileChangeItem } from "@renderer/features/threads/utils/timelineItems";
const item: FileChangeItem = {
  kind: "fileChange",
  itemId: "patch",
  status: "failed",
  final: true,
  changes: [
    { operation: "add", path: "甲.md", diff: "<script>example</script>" },
    { operation: "update", path: "乙.md", movePath: "新/乙.md", diff: "@@\n-old\n+new" },
    { operation: "update", path: "丙.md", movePath: null, diff: "@@ unchanged" },
    { operation: "delete", path: "旧.md", diff: "" },
  ],
};
test("renders distinct file operations with escaped patch text and preserves the engine outcome", () => {
  const html = renderToStaticMarkup(<FileChangeCard item={item} turnPending={false} />);
  for (const text of [
    "新增",
    "修改",
    "删除",
    "移动",
    "新/乙.md",
    "变更失败",
    "未提供差异内容",
    "&lt;script&gt;",
    "@@\n-old\n+new",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("<script>");
});
test("does not infer success from a closed turn or a declined empty patch", () => {
  for (const [status, label] of [
    ["inProgress", "结果未知"],
    ["declined", "已拒绝"],
  ] as const) {
    const html = renderToStaticMarkup(
      <FileChangeCard item={{ ...item, status, changes: [] }} turnPending={false} />,
    );
    expect(html).toContain(label);
    expect(html).toContain("未提供文件明细");
    expect(html).not.toContain("已完成");
  }
});

test("shows only an eligible completed add snapshot with an honest label", () => {
  const html = renderToStaticMarkup(
    <FileChangeCard
      item={{
        kind: "fileChange",
        itemId: "complete",
        status: "completed",
        final: true,
        changes: [
          {
            operation: "add",
            path: "notes.txt",
            diff: "<b>literal</b>\n",
            writtenTextSnapshot: true,
          },
        ],
      }}
      turnPending={false}
    />,
  );
  expect(html).toContain("查看本回合写入的文本（快照）");
  expect(html).toContain("&lt;b&gt;literal&lt;/b&gt;");
  expect(html).not.toContain("新建");
  expect(html).not.toContain("当前");
  expect(html).not.toContain("证实");
});

test("does not show a snapshot for a non-final or unmarked change", () => {
  const html = renderToStaticMarkup(
    <FileChangeCard
      item={{
        kind: "fileChange",
        itemId: "pending",
        status: "inProgress",
        final: false,
        changes: [{ operation: "add", path: "notes.txt", diff: "hello\n" }],
      }}
      turnPending={true}
    />,
  );
  expect(html).not.toContain("查看本回合写入的文本（快照）");
});
