// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { AgentsSettings } from "@renderer/features/settings/components/agents/AgentsSettings";
import { Chat } from "@renderer/features/threads/components/Chat";

const request = vi.hoisted(() => ({
  getConversationHistory: vi.fn(),
  getMainChatPermissionModes: vi.fn(),
  listComposerModels: vi.fn(),
  submitMessage: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
  subscribeConversation: () => () => {},
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  request.getConversationHistory.mockResolvedValue([]);
  request.getMainChatPermissionModes.mockResolvedValue(["read-only"]);
  request.listComposerModels.mockResolvedValue([]);
  request.submitMessage.mockResolvedValue({ requestId: "ack" });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const project = "D:/project";
const other = "D:/other";
const render = (node: ReactNode) => act(async () => root.render(node));
const control = () => container.querySelector("select")!;
const choose = (value: string) =>
  act(async () => {
    control().value = value;
    control().dispatchEvent(new Event("change", { bubbles: true }));
  });

async function send() {
  const form = container.querySelector<HTMLFormElement>("form.chat-composer")!;
  const textarea = form.querySelector("textarea")!;
  await act(async () => {
    editTextarea(textarea, "fixture");
  });
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

test("persists separate projects and resets an override with the inherited option", async () => {
  await render(<AgentsSettings />);
  expect(container.textContent).toContain("请先选择一个已登记的项目");
  expect(container.querySelector("select")).toBeNull();
  await render(<AgentsSettings workspacePath={project} />);
  expect([...control().options].map(({ value }) => value)).toEqual([
    "inherit",
    ...Array.from({ length: 12 }, (_, index) => String(index + 1)),
  ]);
  expect(control().value).toBe("inherit");
  await choose("2");
  await render(<AgentsSettings workspacePath={other} />);
  expect(control().value).toBe("inherit");
  await choose("4");
  await render(<AgentsSettings workspacePath={project} />);
  expect(control().value).toBe("2");
  await choose("inherit");
  expect(window.localStorage.length).toBe(1);
  await render(<AgentsSettings workspacePath={other} />);
  expect(control().value).toBe("4");
  expect(request.submitMessage).not.toHaveBeenCalled();
});

test("attaches the preference to fresh registered main chat sends only", async () => {
  await render(<AgentsSettings workspacePath={project} />);
  await choose("2");
  const agentsPreferenceKey = window.localStorage.key(0)!;
  window.localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  await render(<Chat key="fresh" workspacePath={project} projectHome registeredProject />);
  await send();
  expect(request.submitMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      workspacePath: project,
      expectedThreadId: null,
      agentsConcurrencyLimit: 2,
    }),
  );

  request.getConversationHistory.mockResolvedValueOnce([
    { threadId: "existing", turnId: "old", prompt: "old", status: "completed", events: [] },
  ]);
  await render(<Chat key="existing" workspacePath={project} registeredProject />);
  await send();
  expect(request.submitMessage).toHaveBeenCalledTimes(2);
  expect(request.submitMessage.mock.lastCall?.[0]).toMatchObject({ expectedThreadId: "existing" });
  expect(request.submitMessage.mock.lastCall?.[0]).not.toHaveProperty("agentsConcurrencyLimit");

  await render(<Chat key="unregistered" workspacePath={project} projectHome />);
  await send();
  expect(request.submitMessage).toHaveBeenCalledTimes(3);
  expect(request.submitMessage.mock.lastCall?.[0]).not.toHaveProperty("agentsConcurrencyLimit");

  window.localStorage.setItem(agentsPreferenceKey, "02");
  await render(<Chat key="corrupt" workspacePath={project} projectHome registeredProject />);
  await send();
  expect(request.submitMessage).toHaveBeenCalledTimes(4);
  expect(request.submitMessage.mock.lastCall?.[0]).not.toHaveProperty("agentsConcurrencyLimit");
});
