import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { CommandCard } from "@renderer/features/threads/components/activity/CommandCard";
import type { CommandItem } from "@renderer/features/threads/utils/timelineItems";

const provisioningError =
  "Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback";
const failed: CommandItem = {
  kind: "command",
  itemId: "cmd",
  command: "Get-Content README.md",
  cwd: "D:\\项目",
  status: "failed",
  final: true,
  output: provisioningError,
  exitCode: -1,
};
function card(change: Partial<CommandItem> = {}) {
  return renderToStaticMarkup(<CommandCard item={{ ...failed, ...change }} turnPending={false} />);
}

test("shows a sandbox launch failure without reporting an exit from a process that never started", () => {
  const html = card();
  expect(html).toContain("命令未启动");
  expect(html).toContain("引擎返回码");
  expect(html).toContain(">-1</dd>");
  expect(html).toContain(provisioningError);
});

test("keeps normal exit codes, declines and ambiguous failures distinct from provisioning failures", () => {
  for (const change of [
    { exitCode: 7 },
    { output: "" },
    { output: `Command stderr: ${provisioningError}` },
    { status: "declined" as const, exitCode: null },
    { final: false },
  ]) {
    const html = card(change);
    expect(html).not.toContain("命令未启动");
    expect(html).toContain("退出码");
  }
});
