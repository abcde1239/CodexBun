// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ApprovalCard } from "@renderer/features/threads/components/approvals/ApprovalCard";

const command = {
  type: "commandApprovalRequested",
  approvalKey: "key",
  threadId: "thread",
  turnId: "turn",
  itemId: "action",
  reason: "允许读取页面的可见内容？",
  cwd: "project",
  command: "读取页面",
  hasRuleSuggestion: false,
} as const;

test("similar command menu focuses a compact action and keeps its exact prefix separate", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onDecide = vi.fn(async () => {});
  try {
    await act(async () =>
      root.render(
        <ApprovalCard
          approval={{
            ...command,
            command: "git status",
            hasRuleSuggestion: true,
            similarCommandPrefix: ["git", "status"],
          }}
          onDecide={onDecide}
        />,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(".approval-menu-trigger")!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    const item = host.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(document.activeElement).toBe(item);
    expect(item.textContent).toBe("允许类似命令");
    expect(document.getElementById(item.getAttribute("aria-describedby")!)?.textContent).toBe(
      "git status",
    );
    await act(async () => item.click());
    expect(onDecide).toHaveBeenCalledExactlyOnceWith("allowSimilar");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test.each([
  { choice: "允许本次任务", scope: "task" },
  { choice: "仅这一次", scope: "once" },
  { choice: "本会话允许", scope: "session" },
] as const)(
  "desktop: $scope approval shows the capabilities and checks expiry",
  async ({ choice, scope }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const onDecide = vi.fn(async () => {});
    const render = (expiresAt: number) =>
      act(async () =>
        root.render(
          <ApprovalCard
            approval={{
              ...command,
              computerApproval: {
                version: 1,

                target: "项目群",
                recipient: "审阅模型",
                purpose: "阅读更新",
                capabilities: ["screenshot", "page"],
                scopes: ["once", "task", "session"],
                expiresAt,
              },
            }}
            onDecide={onDecide}
          />,
        ),
      );
    const getChoice = () =>
      [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === choice)!;
    const now = Date.now();
    try {
      await render(now - 1);
      expect(getChoice().disabled).toBe(true);
      expect(host.textContent).toContain("审批已过期");
      await act(async () => getChoice().click());
      expect(onDecide).not.toHaveBeenCalled();
      await render(now + 60_000);
      expect(host.querySelector("h4")?.textContent).toBe(command.reason);
      expect(host.textContent).toContain("目标：项目群");
      expect(host.textContent).toContain("能力：截取画面并发送给模型、在已核验区域翻页");
      expect(host.textContent).toContain("接收方：审阅模型");
      expect(host.textContent).toContain("用途：阅读更新");
      expect(host.textContent).toContain("同一会话和接收方内有效");
      if (scope === "session") expect(getChoice().closest("details")).toBeNull();
      expect(host.textContent).not.toMatch(/额度|建议|剩余|任务上限|已用|\d/u);
      expect(host.querySelector("input, fieldset")).toBeNull();
      await act(async () => getChoice().click());
      expect(onDecide).toHaveBeenCalledExactlyOnceWith("accept", { version: 1, scope });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);
