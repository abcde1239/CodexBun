import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import { ApprovalCard } from "@renderer/features/threads/components/approvals/ApprovalCard";

test("shows both one-shot choices and every proposed change without submitting or claiming a write", () => {
  const onDecide = vi.fn(async () => {});
  const html = renderToStaticMarkup(
    <ApprovalCard
      approval={{
        type: "fileApprovalRequested",
        approvalKey: "key",
        threadId: "thread",
        turnId: "turn",
        itemId: "patch",
        reason: "移动并移除旧文件",
        changes: [
          { operation: "update", path: "before.ts", movePath: "after.ts", diff: "@@\n-old\n+new" },
          { operation: "delete", path: "other.ts", diff: "<script>old</script>" },
        ],
      }}
      onDecide={onDecide}
    />,
  );
  for (const text of [
    "移动并移除旧文件",
    "before.ts",
    "after.ts",
    "other.ts",
    "@@\n-old\n+new",
    "&lt;script&gt;old&lt;/script&gt;",
  ])
    expect(html).toContain(text);
  expect(html).toContain("查看待审批的文件变更");
  expect(html).not.toContain("选择批准范围");
  expect(html).toContain("拒绝");
  expect(html).toContain("允许一次");
  expect(html).not.toMatch(/已写入|已完成|始终允许/);
  expect(onDecide).not.toHaveBeenCalled();
});
