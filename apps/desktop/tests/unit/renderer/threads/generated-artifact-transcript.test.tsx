// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import type {
  DesktopConversationEvent,
  GeneratedArtifactEvent,
} from "@shared/conversation/conversation";
import { fixturePng } from "../../../fixtures/generatedArtifact.ts";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
}));

const workspacePath = "D:\\fixture-project";
const route = { threadId: "thread", turnId: "turn" };
const artifact: GeneratedArtifactEvent = {
  ...route,
  type: "generatedArtifact",
  itemId: "generated",
  filename: "generated.png",
  base64: fixturePng(),
  width: 1,
  height: 1,
};
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  ({ container, root } = createRendererRoot());
});
afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await removeRendererRoot(root, container);
  vi.unstubAllGlobals();
});

test("renders only the restored artifact with a preview action and an accessible failure state", async () => {
  vi.mocked(getConversationHistory).mockResolvedValue([
    {
      ...route,
      prompt: "示例",
      status: "completed",
      events: [
        artifact,
        {
          ...route,
          type: "message",
          itemId: "reply",
          text: "![不读取](file:///outside.png) ![不获取](https://example.org/remote.png)",
        },
      ],
    },
  ]);
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  expect(container.querySelectorAll("img")).toHaveLength(1);
  const figure = container.querySelector(".generated-artifact")!;
  expect(figure.querySelector("figcaption")?.textContent).toBe("generated.png");
  expect(figure.querySelector("a")).toBeNull();
  expect(figure.querySelector("button")?.getAttribute("aria-haspopup")).toBe("dialog");
  const img = figure.querySelector("img")!;
  expect(img.getAttribute("src")).toBe(`data:image/png;base64,${artifact.base64}`);
  expect(img.alt).toBe("生成的图片");
  expect(figure.closest("details")).toBeNull();
  await act(async () => img.dispatchEvent(new Event("error")));
  expect(figure.querySelector("[role=status]")?.textContent).toBe("无法预览生成的图片。");
  expect(figure.querySelector("img")).toBeNull();
});

test("reconciles a live artifact once in its own turn and preserves the transcript order", async () => {
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
  await act(async () => root.render(<Chat workspacePath={workspacePath} />));
  const form = container.querySelector("form")!;
  const editor = form.querySelector("textarea")!;
  await act(async () => {
    editTextarea(editor, "生成示例");
    form.requestSubmit();
  });
  const { requestId } = vi.mocked(submitMessage).mock.lastCall![0];
  const receive = vi.mocked(subscribeConversation).mock.lastCall![0];
  function emit(event: DesktopConversationEvent["event"]) {
    return act(async () => receive({ workspacePath, requestId, event }));
  }
  await emit({ ...route, type: "turn" });
  await emit({ ...artifact, turnId: "stale" });
  expect(container.querySelector(".generated-artifact")).toBeNull();
  await emit(artifact);
  await emit(artifact);
  await emit({ ...route, type: "message", itemId: "reply", text: "完成" });
  await emit({ ...route, type: "completed" });
  const figures = container.querySelectorAll(".generated-artifact");
  expect(figures).toHaveLength(1);
  expect(figures[0].parentElement?.nextElementSibling?.textContent).toBe("完成");
});
