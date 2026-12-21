// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { test, expect, vi } from "vite-plus/test";
import type { SavedChatDraft } from "@renderer/features/threads/hooks/useChatRouteState";
import { Chat } from "@renderer/features/threads/components/Chat";
import { listComposerResources } from "@renderer/services/composer/composerResources";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
type Controls = ComponentProps<
  typeof import("@renderer/features/composer/components/Composer").Composer
>;
let controls: Controls;
vi.mock("@renderer/services/composer/composerResources", () => ({
  listComposerResources: vi.fn(),
}));
vi.mock("@renderer/features/composer/components/Composer", () => ({
  Composer: (p: Controls) => {
    controls = p;
    return null;
  },
}));
vi.mock("@renderer/services/platform/electrobun", async (load) => ({
  ...(await load<typeof import("@renderer/services/platform/electrobun")>()),
  isDesktop: true,
}));
vi.mock("@renderer/features/composer/hooks/useApprovalAvailability", () => ({
  permissionAvailable: () => true,
  useApprovalAvailability: () => ({ status: "ready", modes: ["read-only"] }),
}));
vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
  listRecoveredQueue: vi.fn(async () => []),
}));

test("bound drafts retain explicit references; history and live turns show their display-only kinds", async () => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const drafts = new Map<string, SavedChatDraft>();
  const ref = { kind: "skills" as const, name: "atlas", handle: "fixture-handle", draftOffset: 4 };
  const plugin = {
    kind: "plugins" as const,
    name: "canvas",
    handle: "plugin-fixture-handle",
    presentation: { displayName: "Canvas", icon: "https://example.test/plugin.png" },
  };
  vi.mocked(listComposerResources).mockImplementation(async (_, kind) => ({
    names: [],
    partial: false,
    references: kind === "plugins" ? [plugin] : [],
  }));
  const references = [ref, plugin];
  const history: Awaited<ReturnType<typeof getConversationHistory>> = [
    {
      threadId: "a",
      turnId: "prior",
      prompt: "历史引用",
      resourceLabels: [
        { kind: "apps", name: "calendar" },
        { kind: "plugins", name: "canvas" },
      ],
      status: "completed",
      events: [],
    },
  ];
  vi.mocked(getConversationHistory)
    .mockResolvedValue(history)
    .mockResolvedValueOnce(history)
    .mockResolvedValueOnce([]);
  const mount = async (id: string, draftHandoff?: ComponentProps<typeof Chat>["draftHandoff"]) => {
    await act(async () =>
      root.render(
        <Chat
          key={id}
          draftHandoff={draftHandoff}
          route={{ id: 1, foreground: true, savedThreadId: id, onRetentionChange: () => {} }}
          registeredProject
          threadDraft={{ key: id, threadId: id, drafts }}
          workspacePath="D:/fixture"
        />,
      ),
    );
  };
  try {
    await mount("a");
    const labels = () =>
      [...el.querySelectorAll(".chat-prompt .resource-mention")].map((label) => label.textContent);
    expect(labels()).toEqual(["Calendar", "Canvas"]);
    expect(el.querySelector(".chat-prompt")?.textContent).toBe("历史引用 Calendar Canvas");
    expect(el.querySelector(".resource-mention img")?.getAttribute("src")).toBe(
      plugin.presentation.icon,
    );
    await act(async () => {
      controls.onEdit("use atlas");
      controls.onResourceReferencesChange?.(references);
    });
    await mount("b");
    expect(controls.draft).toBe("");
    expect(controls.resourceReferences ?? []).toEqual([]);
    await mount("a");
    expect(controls.draft).toBe("use atlas");
    expect(controls.resourceReferences).toEqual(references);
    vi.mocked(submitMessage).mockRejectedValueOnce(new Error("项目引用已过期"));
    await act(async () => {
      expect(controls.onSend).toBeTypeOf("function");
      void controls.onSend!([]);
    });
    expect(vi.mocked(submitMessage).mock.calls[0][0]).toMatchObject({
      text: "use atlas",
      resourceHandles: ["fixture-handle", "plugin-fixture-handle"],
      resourceOffsets: [4, 0],
      expectedThreadId: "a",
    });
    expect(controls.draft).toBe("use atlas");
    expect(controls.resourceReferences).toEqual(references);
    // An accepted send settles after its scoped turn event, dispatched below.
    vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
    await act(async () => {
      expect(controls.onSend).toBeTypeOf("function");
      void controls.onSend!([]);
    });
    const requestId = vi.mocked(submitMessage).mock.calls.at(-1)![0].requestId;
    const receive = vi.mocked(subscribeConversation).mock.calls.at(-1)![0];
    expect(controls.draft).toBe("");
    expect(controls.resourceReferences ?? []).toEqual([]);
    expect(drafts.has("a")).toBe(false);
    await mount("a", { id: 42, text: "from plugin", reference: plugin });
    expect(controls.draft).toBe("from plugin");
    expect(controls.resourceReferences).toEqual([plugin]);
    await act(async () => {
      controls.onEdit("new text");
      receive({
        workspacePath: "D:/fixture",
        requestId,
        event: { type: "turn", threadId: "a", turnId: "t" },
      });
    });
    expect(controls.draft).toBe("new text");
    expect(controls.resourceReferences).toEqual([plugin]);
    expect(labels().slice(-2)).toEqual(["Canvas", "Atlas"]);
    const bubble = [...el.querySelectorAll(".chat-prompt")].at(-1)!;
    expect(bubble.textContent).toBe("Canvasuse Atlasatlas");
    expect(bubble.querySelector('[data-kind="skills"] svg')).toBeTruthy();
    const image = bubble.querySelector('[data-kind="plugins"] img')!;
    expect(image.getAttribute("src")).toBe(plugin.presentation.icon);
    await act(async () => {
      image.dispatchEvent(new Event("error"));
    });
    expect(bubble.querySelector('[data-kind="plugins"] svg')).toBeTruthy();
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await act(async () =>
      bubble
        .nextElementSibling!.querySelector<HTMLButtonElement>('[aria-label="复制消息"]')!
        .click(),
    );
    expect(writeText).toHaveBeenCalledWith("@canvasuse @atlasatlas");
    expect(el.textContent).not.toContain("fixture-handle");
    expect(el.querySelector(".mcp-activity")).toBeNull();
    await act(async () =>
      receive({
        workspacePath: "D:/fixture",
        requestId,
        event: {
          type: "mcpToolCall",
          threadId: "a",
          turnId: "t",
          itemId: "tool-item",
          server: "example",
          tool: "lookup",
          stage: "completed",
          status: "failed",
        },
      }),
    );
    expect(el.querySelector(".mcp-activity")?.textContent).toContain("example / lookup");
    expect(el.querySelector(".mcp-activity")?.getAttribute("data-mcp-state")).toBe("failed");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    localStorage.removeItem("codexBun.permissions.showReadOnly");
    vi.unstubAllGlobals();
  }
});
