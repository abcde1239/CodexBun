// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { CompletedTurnFooter } from "@renderer/features/threads/components/messages/CompletedTurnFooter";
const turn: ComponentProps<typeof CompletedTurnFooter>["turn"] = {
  status: "completed",
  requestId: "request",
  prompt: "not copied",
  approvals: [],
  closedApprovalKeys: [],
  items: [
    { kind: "reply", text: "plan only", plan: true, final: true },
    { kind: "reply", text: "working commentary", final: true, phase: "commentary" },
    { kind: "reply", text: "  结束\n", final: true, phase: "final_answer" },
  ],
};
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
});
const render = (patch: Partial<typeof turn> = {}) =>
  act(async () => root.render(<CompletedTurnFooter turn={{ ...turn, ...patch }} />));
test("omits unsupported reply actions and keeps elapsed time next to copy when known", async () => {
  await render({ durationMs: 80_000, items: turn.items.slice(-1) });
  const group = host.querySelector("[role=group]")!;
  const [copy, time] = group.children;
  expect(copy?.getAttribute("aria-label")).toBe("复制回复");
  expect(group.querySelectorAll("button")).toHaveLength(1);
  expect(time?.textContent).toBe("1:20");
  expect(host.querySelector("[popover]")).toBeNull();
  expect(host.textContent).not.toContain("回复已完成");
  await render();
  expect(host.querySelector(".chat-turn-time")).toBeNull();
});
test("copies only assistant reply text, preserves formatting, and reports clipboard rejection", async () => {
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await render();
  const copy = host.querySelector("button")!;
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledWith("  结束\n");
  expect(host.querySelector("[role=status].chat-sr-only")?.textContent).toBe("已复制");
  await act(async () => copy.click());
  expect(host.querySelector("[role=status].chat-turn-action-status")?.textContent).toBe(
    "无法复制回复",
  );
});
test("only completed turns containing assistant reply text receive a footer", async () => {
  for (const status of ["pending", "interrupted", "failed", "unknown"] as const) {
    await render({ status });
    expect(host.childElementCount).toBe(0);
  }
  await render({ items: [{ kind: "reply", text: "only plan", plan: true, final: true }] });
  expect(host.childElementCount).toBe(0);
});

test("legacy multipart replies retain their copy format", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await render({
    items: [
      { kind: "reply", text: "first", final: true },
      { kind: "reply", text: "  last\n", final: true },
    ],
  });
  await act(async () => host.querySelector("button")!.click());
  expect(writeText).toHaveBeenCalledWith("first\n\n  last\n");
});
