import { expect, test } from "vite-plus/test";
import { recordRetry } from "@renderer/features/threads/utils/retryHistory";

test("groups adjacent retries, skips repeated progress snapshots and bounds retained reasons", () => {
  const retry = { label: "正在重新连接 1/5", detail: "等待上游响应超时。" };
  const first = recordRetry(undefined, retry);
  expect(recordRetry(first, retry, retry)).toBe(first);
  expect(recordRetry(first, { label: "正在核对连接", detail: "正在检查。" })).toBe(first);
  let history = recordRetry(first, { ...retry, label: "正在重新连接 2/5" }, retry);
  expect(history?.reasons).toEqual([{ detail: retry.detail, count: 2 }]);
  for (let i = 0; i < 10; i++) history = recordRetry(history, { ...retry, detail: `原因 ${i}` });
  expect(history?.total).toBe(12);
  expect(history?.reasons).toHaveLength(8);
  expect(history?.reasons[0]?.detail).toBe("原因 2");
});
