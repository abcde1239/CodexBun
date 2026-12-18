// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { TurnMessages } from "@renderer/features/threads/components/messages/TurnMessages";

it("copies a single original reply or plan from a turn containing tool output", async () => {
  const source = "**Markdown**\n\n`code`";
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <TurnMessages
          turn={{
            requestId: "r",
            prompt: "question",
            status: "completed",
            approvals: [],
            closedApprovalKeys: [],
            items: [
              { kind: "reply", itemId: "before", final: true, text: source },
              {
                kind: "command",
                itemId: "cmd",
                final: true,
                command: "demo",
                output: "only in shell",
                cwd: "",
                status: "completed",
                exitCode: 0,
              },
              { kind: "reply", itemId: "plan", plan: true, final: true, text: "- task" },
              { kind: "reply", itemId: "after", final: true, text: "next" },
            ],
          }}
        />,
      ),
    );
    for (const label of ["复制这条回复", "复制计划"]) {
      const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      expect(button).toBeTruthy();
      await act(async () => button!.click());
    }
    expect(writeText.mock.calls).toEqual([[source], ["- task"]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
