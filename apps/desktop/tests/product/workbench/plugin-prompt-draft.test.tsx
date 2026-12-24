// @vitest-environment jsdom
import { App } from "@renderer/App";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { editTextarea } from "../../support/editTextarea";

const rpc = vi.hoisted(() => ({
  request: {
    getWorkspace: vi.fn(),
    startLocalChat: vi.fn(),
    listWorkspaceThreads: vi.fn(),
    getProjectThreads: vi.fn(),
    activateWorkspaceThread: vi.fn(),
    listSavedProjects: vi.fn(async () => ({ projects: [], registeredCount: 0 })),
    listSavedLocalChats: vi.fn(async () => []),
    getWorkspaceThreadSnapshot: vi.fn(async () => null),
    getConversationHistory: vi.fn(async () => []),
    getMainChatPermissionModes: vi.fn(async () => ["request-approval"]),
    listComposerModels: vi.fn(async () => [
      { id: "fixture", label: "fixture", efforts: [], defaultEffort: null, isDefault: true },
    ]),
    getWindowChromeState: vi.fn(async () => ({ custom: true, maximized: false })),
    listManagedResources: vi.fn(),
    browseManagedPlugin: vi.fn(),
    listComposerResources: vi.fn(),
    readComposerResourceTarget: vi.fn(),
    submitMessage: vi.fn(),
    changeManagedResource: vi.fn(),
  },
}));

vi.mock("@renderer/services/platform/electrobun", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/services/platform/electrobun")>()),
  isDesktop: true,
  getDesktopRpc: async () => rpc,
}));

const prompt = "Inspect the mock plugin design.";
const project = { path: "project", name: "Project" };
const sample = {
  key: "example-market",
  title: "Example extension",
  source: "example@fixture",
  installed: false,
  canBrowse: true,
  state: "available",
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  publishResourceChange();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rpc.request.listManagedResources.mockImplementation(async ({ group }) => ({
    entries: group === "market" ? [sample] : [],
    partial: false,
  }));
  rpc.request.browseManagedPlugin.mockResolvedValue({
    kind: "plugin",
    name: sample.title,
    description: "Engine fixture",
    examplePrompts: [prompt],
    skills: [],
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function input() {
  return host.querySelector<HTMLTextAreaElement>(
    ".shell:not([hidden]) #main-chat-pane .composer textarea",
  )!;
}

async function openExample() {
  const plugins = Array.from(
    host.querySelectorAll<HTMLButtonElement>(".navigation-rail button"),
  ).find((button) => button.getAttribute("aria-label") === "插件")!;
  await act(async () => plugins.click());
  await act(async () => host.querySelector<HTMLButtonElement>("[data-plugin-card-key]")!.click());
  return Array.from(
    host.querySelectorAll<HTMLButtonElement>(".plugin-detail-examples button"),
  ).find((button) => button.textContent?.includes(prompt))!;
}

test.each([true, false])(
  "Try now attaches only a handle with the canonical plugin ID (verified: %s)",
  async (verified) => {
    rpc.request.getWorkspace.mockResolvedValue(project);
    const catalog = { activeThreadId: null, threads: [] };
    rpc.request.listWorkspaceThreads.mockResolvedValue(catalog);
    rpc.request.getProjectThreads.mockResolvedValue(catalog);
    rpc.request.activateWorkspaceThread.mockResolvedValue(catalog);
    rpc.request.listManagedResources.mockImplementation(async ({ group }) => ({
      entries:
        group === "market"
          ? [{ ...sample, installed: true, state: "enabled", starterPrompt: prompt }]
          : [],
      partial: false,
    }));
    rpc.request.listComposerResources.mockResolvedValue({
      names: [sample.title],
      partial: false,
      references: [
        {
          kind: "plugins",
          name: sample.title,
          handle: "wrong",
          presentation: { displayName: "Wrong plugin" },
        },
        {
          kind: "plugins",
          name: sample.title,
          handle: "candidate",
          presentation: { displayName: "Verified plugin" },
        },
      ],
    });
    const verification = Promise.withResolvers<void>();
    rpc.request.readComposerResourceTarget.mockImplementation(async ({ handle }) => {
      await verification.promise;
      return {
        kind: "plugin",
        pluginId: verified && handle === "candidate" ? sample.source : "other@fixture",
      };
    });

    await act(async () => root.render(<App />));
    await openExample();
    const tryNow = [
      ...host.querySelectorAll<HTMLButtonElement>(".plugin-detail-header button"),
    ].find((button) => button.textContent?.includes("立即试用"))!;
    await act(async () => tryNow.click());

    const progress = host.querySelector(".composer .loading-indicator [role='status']");
    expect(progress?.getAttribute("class")).toBe("chat-sr-only");
    expect(progress?.textContent).toBe("正在验证插件引用");
    expect(input().value).not.toContain(prompt);
    expect(host.querySelector(".composer-remove-mention")).toBeNull();
    await act(async () => verification.resolve());

    expect(host.querySelector(".composer .loading-indicator")).toBeNull();
    expect(input().value.endsWith(prompt)).toBe(true);
    expect(rpc.request.readComposerResourceTarget).toHaveBeenCalledWith(
      { workspacePath: project.path, handle: "candidate" },
      expect.anything(),
    );
    const references = Array.from(host.querySelectorAll(".composer-remove-mention")).map(
      (button) => button.textContent,
    );
    expect(references).toEqual(verified ? [expect.stringContaining("Verified plugin")] : []);
    const warning = document.querySelector('.app-notification[data-type="warning"]');
    if (verified) expect(warning).toBeNull();
    else expect(warning?.textContent).toContain("此次仅插入示例文本");
    expect(rpc.request.submitMessage).not.toHaveBeenCalled();
    expect(rpc.request.changeManagedResource).not.toHaveBeenCalled();
  },
);

test("preserves a saved-thread draft and appends to the next unsent blank draft", async () => {
  const threads = [{ id: "saved", title: "Saved thread" }];
  let activeThreadId: string | null = "saved";
  const catalog = async () => ({ activeThreadId, threads });
  rpc.request.getWorkspace.mockResolvedValue(project);
  rpc.request.listWorkspaceThreads.mockImplementation(catalog);
  rpc.request.getProjectThreads.mockImplementation(catalog);
  rpc.request.activateWorkspaceThread.mockImplementation(async ({ threadId }) => {
    activeThreadId = threadId;
    return catalog();
  });

  await act(async () => root.render(<App />));
  const savedDraft = input();
  await act(async () => editTextarea(savedDraft, "Keep my saved-thread draft"));
  const firstExample = await openExample();
  expect(rpc.request.activateWorkspaceThread).not.toHaveBeenCalled();
  await act(async () => firstExample.click());

  expect(rpc.request.activateWorkspaceThread).toHaveBeenCalledOnce();
  expect(savedDraft.value).toBe("Keep my saved-thread draft");
  expect(input().value).toBe(prompt);
  await act(async () => editTextarea(input(), "My editable scratch draft"));
  const secondExample = await openExample();
  await act(async () => secondExample.click());

  expect(input().value).toBe(`My editable scratch draft\n${prompt}`);
  expect(rpc.request.activateWorkspaceThread).toHaveBeenCalledOnce();
  expect(rpc.request.readComposerResourceTarget).not.toHaveBeenCalled();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(rpc.request.changeManagedResource).not.toHaveBeenCalled();
});

test("opens a projectless draft via the usual new-chat flow after an explicit click", async () => {
  rpc.request.getWorkspace.mockResolvedValue(null);
  rpc.request.startLocalChat.mockResolvedValue({
    path: "local-chat:fixture",
    name: "Local chat",
    kind: "projectless",
    selectedLocalThreadId: null,
  });
  await act(async () => root.render(<App />));
  const example = await openExample();
  expect(rpc.request.startLocalChat).not.toHaveBeenCalled();
  await act(async () => example.click());

  expect(rpc.request.startLocalChat).toHaveBeenCalledOnce();
  expect(input().value).toBe(prompt);
  await act(async () => editTextarea(input(), "Edited locally"));
  expect(input().value).toBe("Edited locally");
  expect(rpc.request.readComposerResourceTarget).not.toHaveBeenCalled();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(rpc.request.changeManagedResource).not.toHaveBeenCalled();
});
