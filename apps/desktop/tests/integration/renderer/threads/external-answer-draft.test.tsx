// @vitest-environment jsdom
import { App } from "@renderer/App";
import type { AgentRow, ExternalAction } from "@shared/conversation/externalAgents";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { editTextarea } from "../../../support/editTextarea";

const workspace = { path: "project", name: "Project" };
const parent = "parent";
const other = "other";
const threads = [
  { id: parent, title: "Parent chat" },
  { id: other, title: "Other chat" },
];
const profile = { id: "peer", name: "Peer", address: "http://localhost:4567/" };
const response =
  "Keep this line\n\n[Outside](https://example.test/page) ![Remote](https://example.test/pixel.png)";
const previous: AgentRow = {
  delegationId: "first",
  profileId: profile.id,
  name: profile.name,
  task: "Initial request",
  state: "completed",
  result: { text: "Unselected answer", truncated: false },
  canContinue: false,
  canCheck: false,
  cancelRequested: false,
};
const selected: AgentRow = {
  ...previous,
  delegationId: "second",
  previousId: previous.delegationId,
  task: "Follow-up request",
  result: { text: response, truncated: true },
};
const preview: AgentRow = {
  ...previous,
  delegationId: "preview",
  task: "Streaming request",
  state: "running",
  preview: "Streaming preview",
  result: undefined,
  canCheck: true,
};
const rpc = vi.hoisted(() => ({
  request: {
    getWorkspace: vi.fn(),
    listWorkspaceThreads: vi.fn(),
    getProjectThreads: vi.fn(),
    activateWorkspaceThread: vi.fn(),
    listSavedProjects: vi.fn(),
    listSavedLocalChats: vi.fn(async () => []),
    getWorkspaceThreadSnapshot: vi.fn(async () => null),
    getConversationHistory: vi.fn(),
    getMainChatPermissionModes: vi.fn(async () => ["request-approval"]),
    listComposerModels: vi.fn(async () => [
      { id: "fixture", label: "fixture", efforts: [], defaultEffort: null, isDefault: true },
    ]),
    getWindowChromeState: vi.fn(async () => ({ custom: true, maximized: false })),
    externalAgentSettings: vi.fn(),
    externalAgentTask: vi.fn(),
    submitMessage: vi.fn(),
    openExternalHttpsLink: vi.fn(),
  },
}));
vi.mock("@renderer/services/platform/electrobun", async (load) => ({
  ...(await load<typeof import("@renderer/services/platform/electrobun")>()),
  isDesktop: true,
  getDesktopRpc: async () => rpc,
}));

const browserOpen = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let rows: AgentRow[];
beforeEach(() => {
  vi.clearAllMocks();
  rows = [previous, selected, preview];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  window.addEventListener("codexbun-open-browser", browserOpen);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  let activeThreadId = parent;
  const catalog = async () => ({ activeThreadId, threads });
  rpc.request.getWorkspace.mockResolvedValue(workspace);
  rpc.request.getConversationHistory.mockImplementation(async () => ({
    turns: [],
    threadId: activeThreadId,
  }));
  rpc.request.listSavedProjects.mockResolvedValue({ projects: [workspace], registeredCount: 1 });
  rpc.request.listWorkspaceThreads.mockImplementation(catalog);
  rpc.request.getProjectThreads.mockImplementation(catalog);
  rpc.request.activateWorkspaceThread.mockImplementation(async ({ threadId }) => {
    activeThreadId = threadId;
    return catalog();
  });
  rpc.request.externalAgentSettings.mockResolvedValue({ enabled: true, profiles: [profile] });
  rpc.request.externalAgentTask.mockImplementation(async (request: ExternalAction) => ({
    rows: request.workspacePath === workspace.path && request.parentThreadId === parent ? rows : [],
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.removeEventListener("codexbun-open-browser", browserOpen);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function input() {
  return host.querySelector<HTMLTextAreaElement>("#main-chat-pane .composer textarea")!;
}
function click(button: HTMLButtonElement | null | undefined) {
  expect(button).toBeTruthy();
  return act(async () => button!.click());
}
function taskPanel() {
  return host.querySelector<HTMLElement>("[data-main-external]");
}
function draftButton() {
  return [...(taskPanel()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "添加到父会话草稿",
  );
}
async function openTask(index: number) {
  const trigger = host.querySelector<HTMLButtonElement>(".thread-summary-trigger");
  if (trigger?.getAttribute("aria-expanded") !== "true") await click(trigger);
  const overview = host.querySelector<HTMLButtonElement>(".thread-summary-agent-overview");
  if (overview?.getAttribute("aria-expanded") !== "true") await click(overview);
  await click(
    host.querySelectorAll<HTMLButtonElement>(".a2a-history-rows .thread-summary-child")[index],
  );
}

function assertNoExternalEffect() {
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(rpc.request.openExternalHttpsLink).not.toHaveBeenCalled();
  expect(browserOpen).not.toHaveBeenCalled();
  expect(
    rpc.request.externalAgentTask.mock.calls.every(([request]) => request.action === "list"),
  ).toBe(true);
}

test.each([false, true])(
  "quotes only the selected external answer (text selection: %s)",
  async (fragment) => {
    await act(async () => root.render(<App />));
    await act(async () => editTextarea(input(), "My draft\nKeep this too"));
    await openTask(0);
    const history = taskPanel()?.querySelector<HTMLDetailsElement>(".a2a-task-history-toggle");
    expect(history).not.toBeNull();
    history!.open = true;
    await click(history!.querySelectorAll(".thread-summary-child")[1] as HTMLButtonElement);
    const answer = taskPanel()!.querySelector(".a2a-task-output")!;
    expect(answer.textContent).toContain("Keep this line");
    expect(answer.querySelector("a, img, iframe, video, audio")).toBeNull();
    if (fragment) {
      const range = document.createRange();
      const text = answer.querySelector("p")!.firstChild!;
      range.setStart(text, 5);
      range.setEnd(text, 9);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      expect(selection.toString()).toBe("this");
    }
    expect(input().value).toBe("My draft\nKeep this too");
    await click(draftButton());
    expect(taskPanel()).toBeNull();
    expect(input().value).toBe(
      fragment
        ? "My draft\nKeep this too\n> this\n\n"
        : `My draft\nKeep this too\n${response.replace(/^/gm, "> ")}\n\n`,
    );
    assertNoExternalEffect();
  },
);

test("streaming previews aren’t offered and a detached action can’t write to another chat", async () => {
  await act(async () => root.render(<App />));
  await act(async () => editTextarea(input(), "Original draft"));
  await openTask(2);
  expect(taskPanel()?.textContent).toContain("Streaming preview");
  expect(draftButton()).toBeUndefined();
  await click(taskPanel()?.querySelector<HTMLButtonElement>(".project-bar button"));
  await openTask(1);
  const staleButton = draftButton();
  expect(staleButton).toBeTruthy();
  await click(
    [...host.querySelectorAll<HTMLButtonElement>("button.sidebar-thread")].find((button) =>
      button.textContent?.includes("Other chat"),
    ),
  );
  expect(rpc.request.activateWorkspaceThread).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: other }),
    expect.anything(),
  );
  expect(taskPanel()).toBeNull();
  expect(staleButton?.isConnected).toBe(false);
  await click(staleButton);
  expect(input().value).toBe("");
  await click(
    [...host.querySelectorAll<HTMLButtonElement>("button.sidebar-thread")].find((button) =>
      button.textContent?.includes("Parent chat"),
    ),
  );
  expect(input().value).toBe("Original draft");
  assertNoExternalEffect();
});

test.each([
  { flag: "historical", evidence: { historical: true } },
  { flag: "recovered", evidence: { recovered: true } },
  { flag: "unverified", evidence: { unverified: true } },
] as const)(
  "does not offer draft transfer when the result is $flag",
  async ({ flag, evidence }) => {
    rows = [previous, { ...selected, ...evidence }];
    await act(async () => root.render(<App />));
    await act(async () => editTextarea(input(), "Original draft"));
    await openTask(1);
    expect(taskPanel()).not.toBeNull();
    if (flag !== "recovered") expect(taskPanel()?.textContent).toContain("Keep this line");
    expect(draftButton()).toBeUndefined();
    expect(input().value).toBe("Original draft");
    assertNoExternalEffect();
  },
);
