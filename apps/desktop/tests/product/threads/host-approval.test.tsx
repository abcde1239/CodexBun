// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import { WindowApprovalLayer } from "@renderer/features/threads/components/approvals/HostApprovalCard";
import { reviewHostApproval, dismissHostApproval } from "@renderer/services/platform/hostApprovals";
import { windowApprovals } from "@host/workspace/turns/windowApprovals.ts";
import { confirmPluginToolCall } from "@host/codex/resources/pluginToolConsent.ts";

vi.mock("@renderer/services/conversations/conversation", async (original) => ({
  ...(await original<object>()),
  subscribeConversation: () => () => {},
  getConversationHistory: async () => [
    { threadId: "thread", turnId: "turn", prompt: "test", status: "completed", events: [] },
  ],
}));

test("a window action outside chat uses the same card and a refusal completes the host request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el),
    owner = new AbortController();
  const queue = windowApprovals(
    reviewHostApproval,
    (id) => dismissHostApproval({ id }),
    owner.signal,
  );
  const prototype = HTMLDialogElement.prototype;
  const show = Object.getOwnPropertyDescriptor(prototype, "showModal");
  const close = Object.getOwnPropertyDescriptor(prototype, "close");
  Object.defineProperty(prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  try {
    await act(async () => root.render(<WindowApprovalLayer />));
    let result!: Promise<boolean>;
    await act(async () => {
      result = queue.confirmGitUnstage("project", "a.txt", owner.signal);
    });
    const card = el.querySelector("dialog[open] .file-approval")!;
    expect(card.textContent).toContain("a.txt");
    expect(card.querySelector(".approval-menu-trigger")).toBeNull();
    await act(async () =>
      card.querySelector<HTMLButtonElement>(".file-approval-actions > button")!.click(),
    );
    expect(await result).toBe(false);
    expect(el.querySelector("dialog")).toBeNull();
  } finally {
    await act(async () => {
      owner.abort();
      root.unmount();
    });
    el.remove();
    if (show) Object.defineProperty(prototype, "showModal", show);
    else Reflect.deleteProperty(prototype, "showModal");
    if (close) Object.defineProperty(prototype, "close", close);
    else Reflect.deleteProperty(prototype, "close");
    vi.unstubAllGlobals();
  }
});

test("the scoped composer card answers Snapshot, remembers exactly its scope, and closes on cancellation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const owner = new AbortController();
  const route = { workspacePath: "project", threadId: "thread" };
  const queue = windowApprovals(
    reviewHostApproval,
    (id) => dismissHostApproval({ id }),
    owner.signal,
  );
  const grants = new Set<string>();
  const fallback = vi.fn(async () => false);
  const capture = (display: number, tool = "Snapshot") =>
    confirmPluginToolCall(
      {
        mode: "form",
        serverName: "reports",
        threadId: route.threadId,
        requestedSchema: { type: "object", properties: {} },
        _meta: {
          codex_approval_kind: "mcp_tool_call",
          persist: "session",
          tool_name: tool,
          tool_params: { display: [display] },
        },
      },
      () => true,
      fallback,
      owner.signal,
      {
        grants,
        source: {
          plugin: "reports@test",
          environment: null,
          fingerprint: "test-schema",
        },
        choose: (details, signal, _snapshot, remember) =>
          queue.ask("允许生成报表快照？", details, signal, remember, route),
      },
    );
  try {
    await act(async () =>
      root.render(
        <>
          <Chat workspacePath="project" />
          <WindowApprovalLayer />
        </>,
      ),
    );
    let answer!: Promise<boolean>;
    await act(async () => {
      answer = capture(0);
    });
    const card = node.querySelector(".chat-composer.approval-dock .file-approval")!;
    expect(card.textContent).toContain("允许生成报表快照？");
    expect(card.textContent).toContain('"display":[0]');
    expect(card.textContent).toContain("允许此次");
    expect(card.textContent).toContain("允许该会话");
    expect(card.textContent).not.toContain("允许类似命令");
    expect(node.querySelector("dialog.window-approval")).toBeNull();
    await act(async () => card.querySelector<HTMLButtonElement>(".approval-menu-trigger")!.click());
    await act(async () => card.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    expect(await answer).toBe(true);
    expect(await capture(1)).toBe(true);
    let delegation!: Promise<string>;
    await act(async () => {
      delegation = queue.ask(
        "允许向外部智能体发送任务？",
        "https://peer.example/\nCheck this change",
        owner.signal,
        false,
        { ...route, kind: "a2a" },
      );
    });
    const external = node.querySelector(".chat-composer.approval-dock .file-approval")!;
    expect(external.querySelector(".approval-kind")?.textContent).toContain("A2A");
    expect(external.textContent).toContain("允许一次");
    expect(external.textContent).not.toContain("允许该会话");
    expect(external.textContent).toContain("Check this change");
    await act(async () =>
      external.querySelector<HTMLButtonElement>(".file-approval-actions > button")!.click(),
    );
    expect(await delegation).toBe("deny");
    expect(node.querySelector(".approval-dock")).toBeNull();
    await act(async () => {
      answer = capture(1, "Click");
    });
    expect(node.querySelector(".approval-dock")).toBeTruthy();
    await act(async () => owner.abort());
    expect(await answer).toBe(false);
    expect(node.querySelector(".approval-dock")).toBeNull();
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      owner.abort();
      root.unmount();
    });
    node.remove();
    vi.unstubAllGlobals();
  }
});
