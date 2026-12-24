// @vitest-environment jsdom
import { editTextarea } from "../../support/editTextarea";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  createLocalChatWorktree,
  getLocalChatWorktreeOptions,
} from "@renderer/services/projectTools/localChatWorktree";
import { openExternalHttpsLink } from "@renderer/services/platform/externalWebLink";
import { App } from "@renderer/App";
import { publishDesktopCatalogChanged } from "@renderer/services/workspaces/desktopCatalog";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { listComposerModels } from "@renderer/services/composer/composerModels";
import { useWindowNavigation } from "@renderer/features/app/hooks/useWindowNavigation";
import { Home, MAX_KEEP_ALIVE_ROUTES } from "@renderer/features/home/components/Home";
import { useWindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import {
  closeWindow,
  getWindowChromeState,
  minimizeWindow,
  toggleMaximizeWindow,
} from "@renderer/services/platform/windowChrome";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import {
  activateWorkspaceThread,
  getProjectThreads,
  getWorkspace,
  getWorkspaceThreadSnapshot,
  listSavedProjects,
  listSavedLocalChats,
  listWorkspaceThreads,
  openSavedProject,
  selectWorkspace,
  startLocalChat,
} from "@renderer/services/workspaces/workspace";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";
import { sendSideChat } from "@renderer/services/conversations/sidechat";

import { listMcpDirectory } from "@renderer/services/conversations/mcpDirectory";
vi.mock("@renderer/services/conversations/mcpDirectory", () => ({ listMcpDirectory: vi.fn() }));
vi.mock("@renderer/services/composer/composerModels", () => ({ listComposerModels: vi.fn() }));
const usageRead = vi.hoisted(() => vi.fn());
const usageWrite = vi.hoisted(() => vi.fn());
const searchChatBodies = vi.hoisted(() => vi.fn());
const managedCatalog = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", async (actual) => ({
  ...(await actual<typeof import("@renderer/services/platform/electrobun")>()),
  isDesktop: true,
  getDesktopRpc: async () => ({
    request: {
      searchChatBodies,
      listManagedResources: managedCatalog,
      getProjectReviewSettings: async ({ workspacePath }: { workspacePath: string }) => ({
        workspacePath,
        reviewEnabled: true,
        navigationEnabled: true,
      }),
      getRepositoryState: async () => ({ remotes: [{ name: "origin" }] }),
      getProjectEnvironment: async () => ({
        revision: "saved",
        actions: [{ id: "setup", name: "Prepare" }],
      }),
      listChatDirectory: async () =>
        (await listSavedLocalChats()).map((row) => ({
          ...row,
          workspacePath: "local-chat:",
          projectName: "",
        })),
      getMainChatPermissionModes: async ({ workspacePath }: { workspacePath: string }) =>
        workspacePath.startsWith("local-chat:") ? ["request-approval", "read-only"] : ["read-only"],
      getProviderSettings: async () => ({ profiles: [], activeId: null }),
      setUsagePricing: async (pricing: unknown) => {
        usageWrite(pricing);
        return true;
      },
      getUsageStatistics: async () => {
        usageRead();
        return {
          pricing: [],
          latency: {
            7: { count: 1, p95: 750, p99: 750 },
            30: { count: 2, p95: 1750, p99: 1750 },
          },
          days: [
            {
              day: "2026-06-21",
              total: 27,
              input: 22,
              output: 5,
              cached: 8,
              cacheWrite: 0,
              reasoning: 2,
              samples: 1,
              costUsd: 0.012345,
              pricedSamples: 1,
              latencySum: 750,
              latencyCount: 1,
            },
          ],
        };
      },
    },
  }),
}));
vi.mock("@renderer/services/projectTools/localChatWorktree", () => ({
  createLocalChatWorktree: vi.fn(),
  getLocalChatWorktreeOptions: vi.fn(),
}));
// Workbench integration checks routing and shell mounting, not xterm or a real PTY.
vi.mock("@renderer/features/terminal/components/ProjectTerminalPanel", () => ({
  ProjectTerminalPanel: ({ workspacePath }: { workspacePath: string }) => (
    <div data-terminal-workspace={workspacePath} />
  ),
}));
vi.mock("@renderer/services/platform/externalWebLink", () => ({ openExternalHttpsLink: vi.fn() }));
vi.mock("@renderer/services/platform/windowChrome", () => ({
  getWindowChromeState: vi.fn(),
  closeWindow: vi.fn(),
  minimizeWindow: vi.fn(),
  toggleMaximizeWindow: vi.fn(),
}));
vi.mock("@renderer/services/conversations/sidechat", () => ({
  resetSideChat: vi.fn(),
  sendSideChat: vi.fn(),
}));
vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  submitMessage: vi.fn(),
  subscribeConversation: vi.fn(),
  interruptTurn: vi.fn(),
  decideFileApproval: vi.fn(),
}));
vi.mock("@renderer/services/workspaces/workspace", async (actual) => ({
  ...(await actual<typeof import("@renderer/services/workspaces/workspace")>()),
  getWorkspace: vi.fn(),
  getProjectThreads: vi.fn(),
  getWorkspaceThreadSnapshot: vi.fn(),
  selectWorkspace: vi.fn(),
  startLocalChat: vi.fn(),
  listSavedProjects: vi.fn(),
  listSavedLocalChats: vi.fn(),
  listWorkspaceThreads: vi.fn(),
  activateWorkspaceThread: vi.fn(),
  openSavedProject: vi.fn(),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let route: Map<string, string | null>;
const projects = [
  { path: "a", name: "Atlas" },
  { path: "b", name: "Birch" },
];
const threads = ["a1", "a2", "a3", "b1"].map((id) => ({ id, title: id }));
const catalog = (path: string) => ({ activeThreadId: route.get(path) ?? null, threads });

const dialogProto = HTMLDialogElement.prototype;
const savedDialogMethods = (["showModal", "close"] as const).map(
  (key) => [key, Object.getOwnPropertyDescriptor(dialogProto, key)] as const,
);
beforeEach(() => {
  Object.defineProperty(dialogProto, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(dialogProto, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  localStorage.removeItem("codexBun.tools.open:a");
  localStorage.removeItem("codexBun.tools.open:b");
  vi.resetAllMocks();
  publishResourceChange();
  managedCatalog.mockResolvedValue({ entries: [], partial: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  route = new Map([
    ["a", "a1"],
    ["b", "b1"],
  ]);
  vi.mocked(getWorkspace).mockResolvedValue(projects[0]!);
  vi.mocked(listComposerModels).mockResolvedValue([
    { id: "fixture", label: "fixture", efforts: [], defaultEffort: null, isDefault: true },
  ]);
  vi.mocked(getWorkspaceThreadSnapshot).mockResolvedValue(null);
  vi.mocked(getProjectThreads).mockImplementation(async (path) => catalog(path));
  vi.mocked(listSavedProjects).mockResolvedValue({ projects, registeredCount: projects.length });
  vi.mocked(listSavedLocalChats).mockResolvedValue([]);
  vi.mocked(listWorkspaceThreads).mockImplementation(async (path) => catalog(path));
  vi.mocked(activateWorkspaceThread).mockImplementation(async ({ workspacePath, threadId }) => {
    route.set(workspacePath, threadId);
    return catalog(workspacePath);
  });
  vi.mocked(openSavedProject).mockImplementation(async (path, id) => {
    route.set(path, id ?? null);
    return projects.find((project) => project.path === path)!;
  });
  vi.mocked(getWindowChromeState).mockResolvedValue({ custom: true, maximized: false });
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(subscribeConversation).mockReturnValue(() => {});
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await act(async () => root.unmount());
  for (const [name, original] of savedDialogMethods) {
    if (original) Object.defineProperty(dialogProto, name, original);
    else Reflect.deleteProperty(dialogProto, name);
  }
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function click(button: HTMLButtonElement) {
  return act(async () => {
    button.click();
  });
}

test("single custom caption keeps the toolbar and separate wide and split sidebar choices", async () => {
  const split = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query === "(max-width: 900px)" ? split : Object.assign(new EventTarget(), { matches: false }),
  );
  await renderApp();
  expect(host.querySelectorAll(".window-titlebar")).toHaveLength(1);
  expect(host.querySelectorAll(".window-caption-controls button")).toHaveLength(3);
  expect(host.querySelector(".window-drag-region")).not.toBeNull();
  expect(host.querySelector(".application-menu")).not.toBeNull();
  const resize = (matches: boolean) =>
    act(async () => {
      split.matches = matches;
      split.dispatchEvent(new Event("change"));
    });
  const collapsed = () => host.querySelector(".shell")?.getAttribute("data-sidebar-collapsed");
  expect(collapsed()).toBe("false");
  await resize(true);
  expect(collapsed()).toBe("true");
  await click(button("展开侧栏"));
  expect(collapsed()).toBe("false");
  await resize(false);
  await click(button("收起侧栏"));
  await resize(true);
  expect(collapsed()).toBe("false");
  await resize(false);
  expect(collapsed()).toBe("true");
});

test("body search opens the requested project and turn while retaining unrelated drafts", async () => {
  const match = {
    workspacePath: "b",
    projectName: "Birch",
    threadId: "b1",
    turnId: "old-match",
    title: "Birch conversation",
    snippet: { before: "", match: "repeated", after: "" },
  };
  searchChatBodies.mockImplementation(async ({ kind }) =>
    kind === "cancel" ? null : { hits: [match], more: false, partial: [] },
  );
  vi.mocked(getConversationHistory).mockImplementation(async (path) =>
    path === "b"
      ? ["old-match", "new-match"].map((turnId) => ({
          threadId: "b1",
          turnId,
          prompt: "repeated",
          status: "completed" as const,
          events: [],
        }))
      : [],
  );
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  try {
    await act(async () => root.render(<App />));
    expect(searchChatBodies).not.toHaveBeenCalled();
    await act(async () => editTextarea(mainInput(), "Unrelated Atlas draft"));
    await click(host.querySelector<HTMLButtonElement>(".sidebar-search-toggle")!);
    await click(
      host.querySelector<HTMLButtonElement>(".sidebar-search-panel button[aria-pressed]")!,
    );
    const input = host.querySelector<HTMLInputElement>(".sidebar-search-panel input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "repeated",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.waitFor(() => expect(searchChatBodies).toHaveBeenCalled());
    });
    await click(host.querySelector<HTMLButtonElement>(".sidebar-body-hit")!);
    expect(openSavedProject).toHaveBeenCalledExactlyOnceWith("b", "b1");
    expect(document.activeElement).toBe(
      host.querySelector('#main-chat-pane :not([hidden]) > .chat-column > [data-turn-index="0"]'),
    );
    expect(mainInput().value).toBe("");
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }),
      );
    });
    expect(mainInput().value).toBe("Unrelated Atlas draft");
    expect(submitMessage).not.toHaveBeenCalled();
  } finally {
    height.mockRestore();
  }
});

async function selectSidebarRow(row: HTMLButtonElement) {
  const before = vi.mocked(activateWorkspaceThread).mock.calls.length;
  await click(row);
  await act(async () => {
    await vi.waitFor(() => expect(activateWorkspaceThread).toHaveBeenCalledTimes(before + 1));
  });
}

test.each([false, true])(
  "measures confirmed routes through the mounted sidebar (receipts: %s)",
  async (receipts) => {
    const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 12));
    const history = (threadId: string, prompt = threadId) => [
      { threadId, turnId: prompt, prompt, status: "completed" as const, events: [] },
    ];
    let updated = false;
    const confirmation = (path: string, threadId: string | null) => {
      const label = updated && threadId === "a1" ? "Updated A" : threadId;
      return {
        ...catalog(path),
        ...(receipts &&
          threadId &&
          label && {
            routeHistory: {
              threadId,
              turns: history(threadId, label),
              revision: label,
            },
          }),
      };
    };
    vi.mocked(getConversationHistory).mockImplementation(async (path) => {
      await delay();
      const id = route.get(path);
      return id ? history(id) : [];
    });
    vi.mocked(listWorkspaceThreads).mockImplementation(async (path) => {
      await delay();
      return catalog(path);
    });
    vi.mocked(activateWorkspaceThread).mockImplementation(async ({ workspacePath, threadId }) => {
      await delay();
      route.set(workspacePath, threadId);
      return confirmation(workspacePath, threadId);
    });
    vi.mocked(openSavedProject).mockImplementation(async (path, threadId) => {
      await delay();
      route.set(path, threadId ?? null);
      return {
        ...projects.find((project) => project.path === path)!,
        ...(receipts && { navigation: confirmation(path, threadId ?? null) }),
      };
    });
    const ready = async (label: string) => {
      for (let i = 0; i < 100; i++) {
        if (host.querySelector(".chat-prompt")?.textContent === label && !mainInput().disabled)
          return;
        await act(() => new Promise<void>((resolve) => setTimeout(resolve, 2)));
      }
      expect(host.querySelector(".chat-prompt")?.textContent).toBe(label);
      expect(mainInput().disabled).toBe(false);
    };
    await act(async () => root.render(<App />));
    await ready("a1");
    const select = async (project: string, id: string, label = id) => {
      const scope = host.querySelector('[aria-label="' + project + '"]')!;
      const target = [
        ...scope.querySelectorAll<HTMLButtonElement>(
          "button.sidebar-thread, button.sidebar-inactive-thread",
        ),
      ].find((row) => row.textContent === id)!;
      const start = performance.now();
      await click(target);
      await ready(label);
      return performance.now() - start;
    };
    await act(async () => editTextarea(mainInput(), "A draft"));
    const first = await select("Atlas", "a2");
    const sameProject = [];
    for (let i = 0; i < 5; i++)
      sameProject.push(await select("Atlas", "a1"), await select("Atlas", "a2"));
    sameProject.push(await select("Atlas", "a1"));
    expect(mainInput().value).toBe("A draft");
    const birch = host.querySelector('[aria-label="Birch"]')!;
    await click(birch.querySelector<HTMLButtonElement>("button.sidebar-toggle")!);
    expect(birch.querySelector("button.sidebar-inactive-thread")).toBeTruthy();
    const crossProject = [];
    for (let i = 0; i < 5; i++)
      crossProject.push(await select("Birch", "b1"), await select("Atlas", "a1"));
    expect(mainInput().value).toBe("A draft");
    if (process.env.CODEXBUN_NAV_TIMINGS) {
      console.warn(
        "navigation-sample",
        JSON.stringify({
          receipts,
          first,
          sameProject,
          crossProject,
          historyReads: vi.mocked(getConversationHistory).mock.calls.length,
          activeCatalogReads: vi.mocked(listWorkspaceThreads).mock.calls.length,
          titlePreviews: vi.mocked(getWorkspaceThreadSnapshot).mock.calls.length,
          projectRegistryReads: vi.mocked(listSavedProjects).mock.calls.length,
        }),
      );
    }
    if (!receipts) return;
    expect(getConversationHistory).toHaveBeenCalledOnce();
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(2);
    expect(getWorkspaceThreadSnapshot).toHaveBeenCalledOnce();
    expect(listSavedProjects).toHaveBeenCalledOnce();
    const editor = mainInput();
    const count = vi.mocked(activateWorkspaceThread).mock.calls.length;
    await select("Atlas", "a1");
    expect(mainInput()).toBe(editor);
    expect(activateWorkspaceThread).toHaveBeenCalledTimes(count);
    await select("Birch", "b1");
    updated = true;
    act(() => publishDesktopCatalogChanged({ workspacePath: "a", scope: "threads" }));
    await select("Atlas", "a1", "Updated A");
    expect(mainInput().value).toBe("A draft");
    expect(getConversationHistory).toHaveBeenCalledOnce();
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(3);
  },
);

async function shortcut(key: string, modifier: "altKey" | "ctrlKey", target: EventTarget = window) {
  const event = new KeyboardEvent("keydown", {
    key,
    [modifier]: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

test("window Back and Forward keep Plugins detail separate from the selected conversation", async () => {
  const idle = new Map<number, () => void>();
  let nextIdle = 0;
  vi.stubGlobal("requestIdleCallback", (run: () => void) => {
    idle.set(++nextIdle, run);
    return nextIdle;
  });
  vi.stubGlobal("cancelIdleCallback", (id: number) => idle.delete(id));
  managedCatalog.mockImplementation(async ({ group }) => ({
    partial: true,
    entries:
      group === "market"
        ? [
            {
              key: "sample-market",
              source: "sample@fixture",
              title: "Sample extension",
              category: "Tools",
              description: "Fixture description",
              installed: false,
              canBrowse: true,
              state: "available",
            },
          ]
        : [],
  }));
  await renderApp();
  expect(managedCatalog).not.toHaveBeenCalled();
  await act(async () => {
    for (const run of idle.values()) run();
  });
  expect(managedCatalog.mock.calls.map(([params]) => params.group)).toEqual(["plugins", "market"]);
  const editor = mainInput();
  act(() => editTextarea(editor, "Preserved project draft"));
  const caption = host.querySelector<HTMLElement>(".window-titlebar")!;
  const back = button("后退", caption);
  const forward = button("前进", caption);
  const rail = host.querySelector<HTMLElement>(".navigation-rail")!;
  await click(button("插件", rail));
  expect(managedCatalog).toHaveBeenCalledTimes(2);
  const shell = host.querySelector<HTMLElement>(".shell")!;
  const cards = () => host.querySelector<HTMLButtonElement>("[data-plugin-card-key]")!;
  const detail = () => host.querySelector<HTMLElement>(".plugin-main h1")?.textContent;
  expect(shell.hidden).toBe(true);
  expect(cards()).toBeTruthy();
  await click(cards());
  expect(detail()).toContain("Sample extension");
  const sideButton = async (button: number, target: HTMLElement = caption) => {
    for (const type of ["mousedown", "mouseup", "auxclick"])
      await act(async () => {
        target.dispatchEvent(new MouseEvent(type, { button, bubbles: true, cancelable: true }));
      });
  };
  const modal = document.body.appendChild(document.createElement("dialog"));
  modal.open = true;
  await sideButton(3, modal);
  modal.remove();
  expect(detail()).toContain("Sample extension");
  await sideButton(3);
  expect(shell.hidden).toBe(true);
  expect(cards()).toBeTruthy();
  await sideButton(4);
  expect(detail()).toContain("Sample extension");
  const miss = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
    dataTransfer: { types: ["Files"] },
  });
  caption.dispatchEvent(miss);
  expect(miss.defaultPrevented).toBe(true);
  await click(back);
  expect(cards()).toBeTruthy();
  expect(forward.disabled).toBe(false);
  expect(await shortcut("ArrowRight", "altKey")).toBe(true);
  expect(detail()).toContain("Sample extension");
  await click(back);
  await click(back);
  expect(shell.hidden).toBe(false);
  expect(mainInput()).toBe(editor);
  expect(editor.value).toBe("Preserved project draft");
  expect(activateWorkspaceThread).not.toHaveBeenCalled();
  expect(openSavedProject).not.toHaveBeenCalled();
  await click(forward);
  expect(shell.hidden).toBe(true);
  expect(cards()).toBeTruthy();
  expect(forward.disabled).toBe(false);
  await click(forward);
  expect(detail()).toContain("Sample extension");
  await click(host.querySelector<HTMLButtonElement>(".plugin-detail-back")!);
  const gallerySearch = () => host.querySelector<HTMLInputElement>('input[aria-label="搜索插件"]')!;
  const search = (field: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await search(gallerySearch(), "Sample");
  const magnifier = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="搜索已安装插件"]')!;
  await click(magnifier());
  await search(
    host.querySelector<HTMLInputElement>('input[aria-label="搜索已安装插件"]')!,
    "Other",
  );
  await click(caption.querySelector<HTMLButtonElement>('[aria-controls="plugin-sidebar"]')!);
  expect(host.querySelector<HTMLElement>("#plugin-sidebar")?.hidden).toBe(true);
  expect(gallerySearch().value).toBe("Sample");
  await click(caption.querySelector<HTMLButtonElement>('[aria-controls="plugin-sidebar"]')!);
  await click(button("显示项目导航", rail));
  expect(mainInput().value).toBe("Preserved project draft");
  await click(button("插件", rail));
  expect(gallerySearch().value).toBe("Sample");
  expect(magnifier().getAttribute("aria-expanded")).toBe("false");
  await click(button("插件", rail));
  expect(gallerySearch().value).toBe("");
  await click(back);
  expect(gallerySearch().value).toBe("Sample");
  const main = () => host.querySelector<HTMLElement>("main.plugin-main")!;
  await click(button("已安装", host.querySelector(".plugin-sidebar")!));
  expect(detail()).toBe("已安装");
  expect(host.querySelector(".manage-extensions")).toBeNull();
  expect(managedCatalog.mock.calls.some(([params]) => params.group === "mcpServers")).toBe(false);
  await click(button("MCP 服务", host.querySelector(".plugin-sidebar")!));
  expect(detail()).toBe("MCP 服务");
  expect(host.querySelector(".manage-extensions")).toBeNull();
  expect(managedCatalog).toHaveBeenCalledWith({ group: "mcpServers" }, expect.anything());
  await click(back);
  expect(detail()).toBe("已安装");
  await click(back);
  expect(gallerySearch().value).toBe("Sample");
  await click(button("管理扩展", main()));
  await waitForSettingsPage();
  const manager = host.querySelector<HTMLElement>(".manage-extensions")!;
  expect(manager).toBeTruthy();
  expect(host.querySelector('.settings-center input[aria-label="搜索设置"]')).toBeTruthy();
  expect(host.querySelector(".plugin-sidebar")).toBeNull();
  expect(caption.querySelector(".window-history-button")).toBeNull();
  await click(button("浏览目录", manager));
  expect(gallerySearch().value).toBe("Sample");
  expect(document.activeElement).toBe(button("管理扩展", main()));
  expect(editor.value).toBe("Preserved project draft");
});

test("a remounted window previews cached titles but only the live catalog enables thread actions", async () => {
  await act(async () => root.render(<App />));
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="关闭窗口"]')!);
  expect(closeWindow).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  root = createRoot(host);

  const live = Promise.withResolvers<Awaited<ReturnType<typeof listWorkspaceThreads>>>();
  const cached = Promise.withResolvers<Awaited<ReturnType<typeof getWorkspaceThreadSnapshot>>>();
  vi.mocked(listWorkspaceThreads).mockClear().mockReturnValueOnce(live.promise);
  vi.mocked(getWorkspaceThreadSnapshot).mockClear().mockReturnValueOnce(cached.promise);
  vi.mocked(getConversationHistory).mockClear();
  await act(async () => root.render(<App />));
  expect(listWorkspaceThreads).toHaveBeenCalledWith("a");
  expect(getWorkspaceThreadSnapshot).toHaveBeenCalledWith("a");
  const historyBeforePreview = vi.mocked(getConversationHistory).mock.calls.slice();
  const composer = () => host.querySelector('form[aria-label="消息输入区"]');
  const initialComposer = composer();
  expect(initialComposer).not.toBeNull();
  await act(async () =>
    cached.resolve({
      activeThreadId: "stale-id",
      threads: [
        { id: "a1", title: "Cached title" },
        { id: "stale-id", title: "Cached now archived" },
      ],
      archivedThreads: [{ id: "cached-archive", title: "Cached archive marker" }],
    }),
  );

  const preview = host.querySelector<HTMLElement>('[aria-label="项目会话预览"]')!;
  expect(preview.closest("[hidden][inert]")).not.toBeNull();
  const startup = host.querySelector(".startup-page [role=status]");
  expect(startup?.textContent).toBe("正在加载会话列表…");
  expect(startup?.querySelector(".startup-spinner")).toBeTruthy();
  expect(preview.textContent).toContain("Cached title");
  expect(preview.textContent).toContain("Cached now archived");
  expect(host.textContent).not.toContain("Cached archive marker");
  expect(preview.querySelector("button, a, [tabindex], [aria-current]")).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="新建会话"]')?.disabled).toBe(
    true,
  );
  await act(async () => {
    const row = preview.querySelector("li")!;
    row.click();
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(getConversationHistory).toHaveBeenCalledTimes(historyBeforePreview.length);
  expect(vi.mocked(getConversationHistory).mock.calls).toEqual(historyBeforePreview);
  expect(composer()).toBe(initialComposer);
  expect(activateWorkspaceThread).not.toHaveBeenCalled();
  expect(submitMessage).not.toHaveBeenCalled();

  await act(async () =>
    live.resolve({
      activeThreadId: "a1",
      threads: [{ id: "a1", title: "Live title" }],
      archivedThreads: [{ id: "stale-id", title: "Confirmed archived" }],
    }),
  );
  expect(host.querySelector('[aria-label="项目会话预览"]')).toBeNull();
  expect(host.querySelector(".startup-page")).toBeNull();
  expect(host.textContent).not.toContain("Cached title");
  expect(host.textContent).not.toContain("Cached now archived");
  const project = host.querySelector('[aria-label="Atlas"]')!;
  expect(
    Array.from(project.querySelectorAll("button")).filter((b) => b.textContent === "Live title"),
  ).toHaveLength(1);
  expect(project.querySelector('.sidebar-thread[aria-current="true"]')?.textContent).toBe(
    "Live title",
  );
  expect(project.textContent).not.toContain("Confirmed archived");
  expect(project.querySelector("summary")).toBeNull();
  expect(project.querySelector('button[aria-label*="Confirmed archived"]')).toBeNull();
  expect(activateWorkspaceThread).not.toHaveBeenCalled();
  expect(submitMessage).not.toHaveBeenCalled();
});

test("an unresolved model catalog does not lock the workbench or trigger another read", async () => {
  vi.useFakeTimers();
  const models = Promise.withResolvers<Awaited<ReturnType<typeof listComposerModels>>>();
  try {
    vi.mocked(getWorkspace).mockResolvedValue(null);
    vi.mocked(listComposerModels).mockReturnValueOnce(models.promise);
    await act(async () => root.render(<App />));
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(host.querySelector(".startup-page")).toBeNull();
    expect(host.querySelector(".shell")?.hasAttribute("inert")).toBe(false);
    await act(async () => models.resolve([]));
    expect(listComposerModels).toHaveBeenCalledTimes(1);
    expect(submitMessage).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("cold start waits for models, keeps the caption usable and releases an empty workspace on failure", async () => {
  const models = Promise.withResolvers<Awaited<ReturnType<typeof listComposerModels>>>();
  vi.mocked(getWorkspace).mockResolvedValue(null);
  vi.mocked(listComposerModels).mockReturnValueOnce(models.promise);
  await act(async () => root.render(<App />));
  const startup = host.querySelector(".startup-page [role=status]");
  expect(startup?.textContent).toBe("正在加载模型…");
  expect(host.querySelector(".shell")?.hasAttribute("inert")).toBe(true);
  expect(await shortcut("o", "ctrlKey")).toBe(false);
  expect(selectWorkspace).not.toHaveBeenCalled();
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="最小化窗口"]')!);
  expect(minimizeWindow).toHaveBeenCalledOnce();
  await act(async () => models.reject(new Error("Model catalog unavailable")));
  expect(host.querySelector(".startup-page")).toBeNull();
  expect(host.querySelector(".shell")?.hasAttribute("hidden")).toBe(false);
  expect(listWorkspaceThreads).not.toHaveBeenCalled();
  expect(listComposerModels).toHaveBeenCalledTimes(1);
});

test.each([
  ["cli-missing", "未安装 Codex CLI"],
  ["login", "Codex 尚未登录"],
  ["handshake", "无法连接 Codex 引擎"],
  ["provider", "模型供应商不可用"],
] as const)(
  "startup shows the %s diagnosis and can retry in the same window",
  async (startupIssue, title) => {
    vi.mocked(listComposerModels)
      .mockResolvedValueOnce({ models: [], startupIssue })
      .mockResolvedValueOnce([
        { id: "fixture", label: "Fixture", efforts: [], defaultEffort: null, isDefault: true },
      ]);
    await renderApp();
    const notice = host.querySelector<HTMLDialogElement>("dialog[open]")!;
    expect(notice.querySelector("h1")?.textContent).toBe(title);
    await click(button("重试", notice));
    expect(listComposerModels).toHaveBeenLastCalledWith(expect.any(String), false, true);
    expect(host.querySelector("dialog[open]")).toBeNull();
    expect(mainInput()).toBeTruthy();
  },
);

test.each([false, true])(
  "a revisit waits for the target history before painting its transcript (failure: %s)",
  async (failRead) => {
    type History = Awaited<ReturnType<typeof getConversationHistory>>;
    const history = (id: string, prompt: string): History => [
      {
        threadId: id,
        turnId: "one",
        prompt,
        status: "completed",
        events: [
          {
            type: "message",
            threadId: id,
            turnId: "one",
            itemId: "answer",
            text: "[example](https://example.com)",
          },
        ],
      },
    ];
    // Evict A's mounted route without filling the completed-reading snapshot cache.
    const fillerIds = Array.from({ length: MAX_KEEP_ALIVE_ROUTES - 1 }, (_, i) => `filler-${i}`);
    const withFillers = (path: string) => ({
      ...catalog(path),
      threads: [...threads, ...fillerIds.map((id) => ({ id, title: id }))],
    });
    vi.mocked(listWorkspaceThreads).mockImplementation(async (path) => withFillers(path));
    vi.mocked(activateWorkspaceThread).mockImplementation(async ({ workspacePath, threadId }) => {
      route.set(workspacePath, threadId);
      return withFillers(workspacePath);
    });
    const delayed = Promise.withResolvers<History>();
    let readsOfA = 0;
    vi.mocked(getConversationHistory).mockImplementation(async (path) => {
      const id = route.get(path);
      if (id === "a1") return readsOfA++ === 0 ? history(id, "Old A") : delayed.promise;
      return id === "a2" ? history(id, "Read B") : [];
    });
    await act(async () => root.render(<App />));
    const select = (name: string) =>
      selectSidebarRow(
        [...host.querySelectorAll<HTMLButtonElement>("button.sidebar-thread")].find(
          (el) => el.textContent === name,
        )!,
      );
    await select("a2");
    expect(host.querySelector(".chat-prompt")?.textContent).toBe("Read B");
    for (const id of fillerIds) await select(id);
    await select("a1");
    expect(host.querySelector(".chat-route-wait")).not.toBeNull();
    expect(host.querySelector(".chat-prompt, .thread-summary-surface, .chat textarea")).toBeNull();
    expect(readsOfA).toBe(2);
    await act(async () =>
      failRead
        ? delayed.reject(new Error("invalid selection"))
        : delayed.resolve(history("a1", "Fresh A")),
    );
    expect(host.querySelector("[data-reading-preview]")).toBeNull();
    expect(host.querySelector(".chat")?.textContent).not.toContain("Old A");
    if (failRead)
      expect(host.querySelector(".chat [role=alert]")?.textContent).toContain("暂时无法同步");
    else expect(host.querySelector(".chat-prompt")?.textContent).toBe("Fresh A");
    expect(mainInput().value).toBe("");
    expect(submitMessage).not.toHaveBeenCalled();
    if (!failRead) {
      const receipt = Promise.withResolvers<Awaited<ReturnType<typeof submitMessage>>>();
      vi.mocked(submitMessage).mockReturnValueOnce(receipt.promise);
      const draft = "Send only to A after confirmed history";
      await act(async () => editTextarea(mainInput(), draft));
      await act(async () => mainInput().form!.requestSubmit());
      expect(submitMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ expectedThreadId: "a1", text: draft }),
      );
      expect(mainInput().value).toBe("");
      await act(async () =>
        receipt.resolve({ requestId: vi.mocked(submitMessage).mock.lastCall![0].requestId }),
      );
    }
  },
);

test("opening a bound chat keeps fast history reads quiet even in the workbench header", async () => {
  const history = Promise.withResolvers<Awaited<ReturnType<typeof getConversationHistory>>>();
  vi.mocked(getConversationHistory).mockReturnValueOnce(history.promise);
  await act(async () => root.render(<App />));
  expect(getConversationHistory).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toMatch(/正在恢复对话|正在同步对话|重新读取对话记录/);
  expect(host.querySelector(".chat textarea")).toBeNull();
  await act(async () => history.resolve([]));
  expect(mainInput()).toBeTruthy();
  expect(submitMessage).not.toHaveBeenCalled();
});

test("the active conversation header exposes More, Summary, Git Changes and Show tabs in order", async () => {
  await renderApp();
  const header = host.querySelector(".project-bar-actions")!;
  const controls = [...header.querySelectorAll<HTMLButtonElement>("button")];
  expect(controls.map((control) => control.getAttribute("aria-label"))).toEqual([
    expect.stringMatching(/^当前聊天操作：/),
    "摘要",
    "显示标签页",
  ]);
  const [more, summary, tabs] = controls;
  await click(more!);
  expect(more!.getAttribute("aria-expanded")).toBe("true");
  await click(more!);
  await click(summary!);
  expect(summary!.getAttribute("aria-expanded")).toBe("true");
  await click(tabs!);
  expect(tabs!.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("[data-terminal-workspace]")).toBeNull();
  const tools = host.querySelector("#project-tools-panel")!;
  const summaryRow = () => tools.querySelector(".tools-page-actions");
  expect(summaryRow()).toBeNull();
  expect(summary!.getAttribute("aria-expanded")).toBe("true");
  await click(button("文件", tools.querySelector(".tools-cards")!));
  const filesTab = tools.querySelector<HTMLButtonElement>('[role="tab"][data-tool="files"]')!;
  expect(document.activeElement).toBe(filesTab);
  await act(async () => {
    filesTab.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Backquote",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const terminalTab = tools.querySelector('[role="tab"][data-tool="terminal"]')!;
  expect(terminalTab.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(terminalTab);
  expect(summaryRow()).toBeNull();
  expect(header.contains(summary!)).toBe(true);
  expect(summary!.getAttribute("aria-expanded")).toBe("true");
  await click(summary!);
  expect(summary!.getAttribute("aria-expanded")).toBe("false");
  expect(summaryRow()).toBeNull();
  await click(filesTab);
  expect(summaryRow()).toBeNull();
  expect(header.contains(summary!)).toBe(true);
});

test("slow saved history waits outside the conversation and reveals the editor with its transcript", async () => {
  vi.useFakeTimers();
  try {
    const history = Promise.withResolvers<Awaited<ReturnType<typeof getConversationHistory>>>();
    vi.mocked(getConversationHistory).mockReturnValueOnce(history.promise);
    await act(async () => root.render(<App />));
    expect(host.querySelector(".chat, .thread-summary-surface")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(200));
    const frame = host.querySelector(
      '.turn-workbench[data-review-open="false"] > .chat-route-wait[data-established-thread]',
    )!;
    expect(
      frame.querySelector('.chat-transcript > .chat-column [data-scene="chat"]'),
    ).not.toBeNull();
    expect(frame.querySelector(":scope > .chat-composer .composer-input-area")).not.toBeNull();
    await act(async () => history.resolve([]));
    expect(host.querySelector(".chat-route-wait")).toBeNull();
    expect(mainInput()).toBeTruthy();
    expect(submitMessage).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("a failed activation keeps verified navigation usable but locks mutations until retry", async () => {
  await act(async () => root.render(<App />));
  const project = host.querySelector('[aria-label="Atlas"]')!;
  const oldRow = [...project.querySelectorAll<HTMLButtonElement>("button.sidebar-thread")].find(
    (b) => b.textContent === "a2",
  )!;
  vi.mocked(activateWorkspaceThread).mockRejectedValueOnce(new Error("selection not confirmed"));
  await selectSidebarRow(oldRow);
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "切换对话失败",
  );
  expect(project.querySelector('[aria-current="true"]')?.textContent).toBe("a1");
  expect(oldRow.disabled).toBe(false);
  expect(
    oldRow.closest("li")?.querySelector<HTMLButtonElement>(".sidebar-thread-archive")?.disabled,
  ).toBe(true);
  await selectSidebarRow(oldRow);
  expect(document.querySelector('.app-notification [role="alert"]')).toBeNull();
  expect(project.querySelector('button.sidebar-thread[aria-current="true"]')?.textContent).toBe(
    "a2",
  );
  expect(activateWorkspaceThread).toHaveBeenCalledTimes(2);
  expect(submitMessage).not.toHaveBeenCalled();
});

test("registry distinguishes initial pending from failure or a confirmed empty list", async () => {
  type Catalog = Awaited<ReturnType<typeof listSavedProjects>>;
  const initial = Promise.withResolvers<Catalog>();
  const stale = Promise.withResolvers<Catalog>();
  vi.mocked(getWorkspace).mockResolvedValue(null);
  vi.mocked(listSavedProjects).mockReturnValueOnce(initial.promise);
  let state!: ReturnType<typeof useWindowWorkspace>;
  function RegistryHarness() {
    state = useWindowWorkspace();
    return null;
  }
  await act(async () => root.render(<RegistryHarness />));
  expect(state.workspace).toBeNull();
  expect(state.projectsLoaded).toBe(false);
  expect(state.projectsError).toBe("");

  await act(async () => initial.reject(new Error("registry unavailable")));
  expect(state.projectsLoaded).toBe(false);
  expect(state.projectsError).toContain("registry unavailable");

  vi.mocked(listSavedProjects)
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce({ projects: [], registeredCount: 0 });
  let staleRequest!: Promise<void>;
  await act(async () => {
    staleRequest = state.refreshProjects();
    await state.refreshProjects();
  });
  expect(state.projectsLoaded).toBe(true);
  expect(state.projects).toEqual([]);
  expect(state.registeredProjectCount).toBe(0);
  expect(state.projectsError).toBe("");
  await act(async () => {
    stale.resolve({ projects, registeredCount: projects.length });
    await staleRequest;
  });
  expect(state.projects).toEqual([]);
  expect(state.registeredProjectCount).toBe(0);

  vi.mocked(listSavedProjects).mockResolvedValueOnce({ projects: [], registeredCount: 1 });
  await act(async () => state.refreshProjects());
  expect(state.projects).toEqual([]);
  expect(state.registeredProjectCount).toBe(1);
});

test("the settings folder picker uses the workbench registry without closing settings", async () => {
  vi.mocked(getWorkspace).mockResolvedValue(null);
  vi.mocked(listSavedProjects).mockResolvedValueOnce({ projects: [], registeredCount: 0 });
  vi.mocked(selectWorkspace).mockResolvedValueOnce(null).mockResolvedValueOnce(projects[0]!);
  await act(async () => root.render(<App />));
  expect(await shortcut(",", "ctrlKey")).toBe(true);
  const findButton = (root: ParentNode, label: RegExp) => {
    const button = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((node) =>
      label.test(node.textContent),
    );
    if (!button) throw new Error(`Cannot find button ${label}`);
    return button;
  };
  await waitForSettingsPage();
  const settings = host.querySelector<HTMLElement>(".settings-center")!;
  await click(findButton(settings, /^\s*\u9879\u76ee\s*$/u));
  const picker = () => findButton(settings, /\u6dfb\u52a0\u9879\u76ee\u6587\u4ef6\u5939/u);
  await click(picker());
  expect(listSavedProjects).toHaveBeenCalledTimes(1);
  expect(host.querySelector(".settings-center")).toBe(settings);
  await click(picker());
  expect(vi.mocked(selectWorkspace).mock.calls).toEqual([[], []]);
  expect(listSavedProjects).toHaveBeenCalledTimes(2);
  expect(settings.textContent).toContain(projects[0]!.name);
  expect(host.querySelector(".settings-center")).toBe(settings);
  expect(host.querySelector(".shell")?.hasAttribute("hidden")).toBe(true);
});

test("window history follows committed selections, not failed retries or initial thread binding", async () => {
  const read = () => host.textContent;
  let control: ReturnType<typeof useWindowWorkspace> | undefined;
  function Harness() {
    const state = useWindowWorkspace();
    control = state;
    const history = useWindowNavigation(state);
    return (
      <>
        <output>
          {state.workspace?.path}:{state.navigation?.activeThreadId ?? "empty"}
        </output>
        <button disabled={!history.canGoBack} onClick={history.goBack}>
          back
        </button>
        <button disabled={!history.canGoForward} onClick={history.goForward}>
          forward
        </button>
      </>
    );
  }
  await act(async () => {
    root.render(<Harness />);
  });
  const [back, forward] = host.querySelectorAll<HTMLButtonElement>("button");
  expect(back!.disabled).toBe(true);
  expect(read()).toContain("a:a1");
  await act(async () => {
    await control!.onActivate("a2");
  });
  expect(listWorkspaceThreads).toHaveBeenCalledTimes(1);
  await act(async () => {
    control!.onOpenProject("b", "b1");
  });
  expect(read()).toContain("b:b1");
  expect(listSavedProjects).toHaveBeenCalledTimes(1);
  expect(listSavedLocalChats).toHaveBeenCalledTimes(1);
  await act(async () => {
    control!.setNavigationLock("unsent draft");
  });
  expect(back!.disabled).toBe(true);
  await click(back!);
  expect(openSavedProject).toHaveBeenCalledTimes(1);
  await act(async () => {
    control!.setNavigationLock("");
  });

  vi.mocked(openSavedProject).mockRejectedValueOnce(new Error("fixture unavailable"));
  await click(back!);
  expect(read()).toContain("b:b1");
  expect(back!.disabled).toBe(false);
  expect(forward!.disabled).toBe(true);
  await click(back!);
  expect(read()).toContain("a:a2");
  expect(forward!.disabled).toBe(false);
  await click(back!);
  expect(read()).toContain("a:a1");
  await click(forward!);
  expect(read()).toContain("a:a2");

  await act(async () => {
    await control!.onActivate(null);
  });
  expect(read()).toContain("a:empty");
  route.set("a", "a3");
  await act(async () => {
    await control!.refresh();
  });
  expect(read()).toContain("a:a3");
  await click(back!);
  expect(read()).toContain("a:a2");
  await click(forward!);
  expect(read()).toContain("a:a3");
  expect(forward!.disabled).toBe(true);
  await click(back!);
  expect(forward!.disabled).toBe(false);
  await act(async () => {
    await control!.onActivate("a1");
  });
  expect(read()).toContain("a:a1");
  expect(forward!.disabled).toBe(true);
});

test("App keeps draft and active turn mounted behind settings and dispatches a workspace shortcut once per allowed press", async () => {
  const listeners = new Set<(event: DesktopConversationEvent) => void>();
  const receive = (event: DesktopConversationEvent) =>
    listeners.forEach((listener) => listener(event));
  vi.mocked(subscribeConversation).mockImplementation((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });
  vi.mocked(selectWorkspace).mockResolvedValue(null);
  await act(async () => {
    root.render(<App />);
  });
  const form = host.querySelector<HTMLFormElement>('form[aria-label="消息输入区"]')!;
  const input = form.querySelector<HTMLTextAreaElement>("textarea")!;
  const rail = host.querySelector<HTMLElement>('.navigation-rail[aria-label="全局导航"]')!;
  const settings = rail.querySelector<HTMLButtonElement>('.appearance-trigger[aria-label="设置"]')!;
  const projects = rail.querySelector<HTMLButtonElement>(".rail-home")!;
  const topRail = rail.querySelector<HTMLElement>(".navigation-rail-top")!;
  const bottomRail = rail.querySelector<HTMLElement>(".navigation-rail-bottom")!;
  expect(
    [...topRail.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
  ).toEqual(["显示项目导航", "用量统计", "插件"]);
  expect(bottomRail.querySelector('[aria-label="设置"]')).toBe(settings);
  const shell = host.querySelector<HTMLElement>(".shell")!;
  const caption = host.querySelector<HTMLElement>('[aria-label="窗口标题栏"]')!;
  const sidebarToggle = caption.querySelector<HTMLButtonElement>(
    '[aria-controls="workspace-sidebar"]',
  )!;
  const closeSettings = () => click(button("后退"));
  await act(async () => {
    editTextarea(input, "保留这份草稿");
  });
  expect(button("新聊天").disabled).toBe(false);
  settings.focus();
  await click(settings);
  await click(document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="设置"]')!);
  await waitForSettingsPage();
  expect(shell.hidden).toBe(true);
  expect(shell.hasAttribute("inert")).toBe(true);
  expect(host.querySelector(".navigation-rail")).toBe(rail);
  expect(rail.closest("[inert], [hidden]")).toBeNull();
  expect(settings.getAttribute("aria-current")).toBe("page");
  expect(projects.getAttribute("aria-expanded")).toBe("false");
  expect(caption.closest("[inert], [hidden]")).toBeNull();
  expect(sidebarToggle.disabled).toBe(true);
  for (const [name, rpc] of [
    ["最小化窗口", minimizeWindow],
    ["最大化窗口", toggleMaximizeWindow],
    ["关闭窗口", closeWindow],
  ] as const) {
    await click(caption.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!);
    expect(rpc).toHaveBeenCalledTimes(1);
  }
  expect(await shortcut("o", "ctrlKey")).toBe(false);
  expect(selectWorkspace).not.toHaveBeenCalled();
  await closeSettings();
  expect(shell.hidden).toBe(false);
  expect(settings.hasAttribute("aria-current")).toBe(false);
  expect(shell.hasAttribute("inert")).toBe(false);
  expect(sidebarToggle.disabled).toBe(false);
  expect(document.activeElement).toBe(settings);
  expect(form.querySelector("textarea")).toBe(input);
  expect(input.value).toBe("保留这份草稿");
  expect(getConversationHistory).toHaveBeenCalledTimes(1);

  await click(form.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  const { requestId, workspacePath } = vi.mocked(submitMessage).mock.calls[0]![0];
  expect(submitMessage).toHaveBeenCalledTimes(1);
  await click(settings);
  await click(document.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="设置"]')!);
  await waitForSettingsPage();
  expect(await shortcut("n", "ctrlKey")).toBe(false);
  await act(async () => {
    receive({ requestId, workspacePath, event: { type: "turn", threadId: "a1", turnId: "turn" } });
    receive({
      requestId,
      workspacePath,
      event: { type: "delta", threadId: "a1", turnId: "turn", text: "设置打开时继续接收" },
    });
  });
  expect(await shortcut("o", "ctrlKey")).toBe(false);
  expect(selectWorkspace).not.toHaveBeenCalled();
  await click(projects);
  expect(shell.hidden).toBe(false);
  expect(document.activeElement).toBe(host.querySelector("#workspace-sidebar"));
  expect(form.isConnected).toBe(true);
  expect(host.querySelector(".chat-transcript")!.textContent).toContain("设置打开时继续接收");
  expect(getConversationHistory).toHaveBeenCalledTimes(1);
  const stop = button("停止回复", form);
  const currentRow = host.querySelector<HTMLButtonElement>(
    'button.sidebar-thread[aria-current="true"]',
  )!;
  await click(currentRow);
  expect(activateWorkspaceThread).not.toHaveBeenCalled();
  expect(button("停止回复", form)).toBe(stop);
  expect(stop.disabled).toBe(false);
  expect(await shortcut("o", "ctrlKey")).toBe(true);
  expect(selectWorkspace).toHaveBeenCalledTimes(1);
  await act(async () => {
    receive({
      requestId,
      workspacePath,
      event: { type: "completed", threadId: "a1", turnId: "turn" },
    });
  });
  expect(await shortcut("o", "ctrlKey")).toBe(true);
  expect(selectWorkspace).toHaveBeenCalledTimes(2);

  const help = Array.from(
    caption.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]'),
  ).find((button) => button.textContent === "帮助")!;
  await click(help);
  await click(caption.querySelector<HTMLButtonElement>('[role="menu"] button')!);
  await waitForSettingsPage();
  expect(host.querySelector(".settings-center h2")?.textContent).toContain("快捷键");
  help.focus();
  await click(help);
  async function escape() {
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  }
  await escape();
  expect(caption.querySelector('[role="menu"]')).toBeNull();
  expect(shell.hidden).toBe(true);
  await escape();
  expect(shell.hidden).toBe(false);
  expect(document.activeElement).toBe(help);
});

async function waitForSettingsPage() {
  await act(() => vi.dynamicImportSettled());
  expect(host.querySelector('.settings-center input[type="search"]')).not.toBeNull();
}

function button(name: string, scope: ParentNode = host) {
  const element = [...scope.querySelectorAll("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === name,
  );
  if (!element) throw new Error(`Missing button: ${name}`);
  return element;
}

const mainInput = () => host.querySelector<HTMLTextAreaElement>("#main-chat-pane textarea")!;
const transcript = () => host.querySelector(".chat-transcript");
const sideInput = () => host.querySelector<HTMLTextAreaElement>(".sidechat textarea")!;
const renderApp = () => act(async () => root.render(<App />));

test.each(["pointer", "keyboard"] as const)(
  "the slash menu starts one guarded new chat via %s",
  async (inputMethod) => {
    await renderApp();
    const newChatOptions = () =>
      [...host.querySelectorAll<HTMLElement>('#main-chat-pane [role="option"]')].filter(
        (option) => option.textContent?.trim() === "新聊天",
      );
    const type = (text: string) =>
      act(async () => {
        const input = mainInput();
        input.focus();
        editTextarea(input, text);
      });

    await type("保留草稿\n/new");
    expect(newChatOptions()).toHaveLength(0);
    expect(mainInput().value).toBe("保留草稿\n/new");

    const parserDone = Promise.withResolvers<void>();
    class ImageReader extends FileReader {
      override readAsDataURL(blob: Blob) {
        this.addEventListener("loadend", () => parserDone.resolve(), { once: true });
        super.readAsDataURL(blob);
      }
    }
    vi.stubGlobal("FileReader", ImageReader);
    const image = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "draft.png", {
      type: "image/png",
    });
    const picker = host.querySelector<HTMLInputElement>('#main-chat-pane input[type="file"]')!;
    Object.defineProperty(picker, "files", { value: [image] });
    await act(async () => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      await parserDone.promise;
    });
    await type("/new");
    expect(newChatOptions()).toHaveLength(0);
    expect(button("查看 draft.png", mainInput().form!).title).toBe("draft.png");
    expect(activateWorkspaceThread).not.toHaveBeenCalled();
    await click(button("移除 draft.png"));

    await type("/ne");
    expect(newChatOptions()).toHaveLength(1);
    const held = Promise.withResolvers<void>();
    vi.mocked(activateWorkspaceThread).mockImplementationOnce(
      async ({ workspacePath, threadId }) => {
        await held.promise;
        route.set(workspacePath, threadId);
        return catalog(workspacePath);
      },
    );
    const [item] = newChatOptions();
    if (inputMethod === "keyboard") {
      expect(item.getAttribute("aria-selected")).toBe("true");
    }
    await act(async () => {
      if (inputMethod === "pointer") {
        item.click();
        item.click();
      } else {
        const enter = () =>
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
        mainInput().dispatchEvent(enter());
        mainInput().dispatchEvent(enter());
      }
    });
    expect(activateWorkspaceThread).toHaveBeenCalledExactlyOnceWith({
      workspacePath: "a",
      threadId: null,
    });
    expect(newChatOptions()).toHaveLength(0);
    await act(async () => held.resolve());
    expect(mainInput().value).toBe("");
    await type("/");
    expect(newChatOptions()).toHaveLength(0);
    expect(submitMessage).not.toHaveBeenCalled();
  },
);

test("/review opens a cancellable scope picker and sends the chosen read-only target only on confirmation", async () => {
  await renderApp();
  expect(host.textContent).not.toContain("代码审查");
  const input = mainInput();
  const type = (text: string) =>
    act(async () => {
      input.focus();
      editTextarea(input, text);
    });
  await type("/rev");
  const option = [...host.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((row) =>
    row.textContent?.includes("代码审查"),
  );
  expect(option).toBeDefined();
  await click(option!);
  const chooser = () => host.querySelector<HTMLDialogElement>(".review-launcher[open]");
  expect(chooser()).toBeTruthy();
  await click(button("取消", chooser()!));
  expect(chooser()).toBeNull();
  expect(document.activeElement).toBe(input);
  await type("/review");
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  const scope = chooser()!.querySelector("select")!;
  await act(async () => {
    scope.value = "baseBranch";
    scope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const branch = chooser()!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      branch,
      "release/next",
    );
    branch.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("准备审查", chooser()!));
  expect(chooser()).toBeNull();
  expect(input.value).toContain("release/next");
  expect(submitMessage).not.toHaveBeenCalled();
  await act(async () => input.form!.requestSubmit());
  expect(submitMessage).toHaveBeenCalledTimes(1);
  const [sent] = vi.mocked(submitMessage).mock.calls[0];
  expect(sent.options?.review).toEqual({ type: "baseBranch", branch: "release/next" });
  expect(sent.permissionMode ?? "read-only").toBe("read-only");
});

test("/side preserves both drafts while hidden and opens a fresh side chat after explicit close", async () => {
  route.set("a", null);
  await renderApp();
  const sideOption = () =>
    [...host.querySelectorAll<HTMLElement>('#main-chat-pane [role="option"]')].find(
      (option) => option.textContent?.trim() === "侧边聊天",
    );
  const type = (text: string) =>
    act(async () => {
      const input = mainInput();
      input.focus();
      editTextarea(input, text);
    });
  await type("/");
  expect(sideOption()).toBeDefined();

  const loaded = Promise.withResolvers<void>();
  class ImageReader extends FileReader {
    override readAsDataURL(blob: Blob) {
      this.addEventListener("loadend", () => loaded.resolve(), { once: true });
      super.readAsDataURL(blob);
    }
  }
  vi.stubGlobal("FileReader", ImageReader);
  const image = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "keep.png", {
    type: "image/png",
  });
  const picker = host.querySelector<HTMLInputElement>('#main-chat-pane input[type="file"]')!;
  Object.defineProperty(picker, "files", { value: [image] });
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await loaded.promise;
  });
  const main = mainInput();
  await type("保留正文\n/side");
  expect(sideOption()).toBeDefined();
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => main.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(true);
  const sideTab = () => host.querySelector<HTMLElement>('[role="tab"][data-tool="sidechat"]')!;
  expect(sideTab().getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(sideTab());
  expect(mainInput()).toBe(main);
  expect(main.value).toBe("保留正文\n");
  expect(button("查看 keep.png", main.form!).title).toBe("keep.png");

  const side = sideInput();
  const sideTabId = sideTab().id;
  await act(async () => editTextarea(side, "独立侧聊草稿"));
  await click(button("关闭右侧栏"));
  expect(side.isConnected).toBe(true);
  expect(side.closest("[inert]")).not.toBeNull();

  await type("保留正文\n/side");
  await act(async () => sideOption()!.click());
  expect(sideTab().getAttribute("aria-selected")).toBe("true");
  expect(host.querySelectorAll('[role="tab"][data-tool="sidechat"]')).toHaveLength(1);
  expect(sideInput()).toBe(side);
  expect(side.value).toBe("独立侧聊草稿");

  await click(button("关闭侧边聊天标签"));
  expect(side.isConnected).toBe(false);
  expect(sideTab()).toBeNull();
  await type("保留正文\n/side");
  await act(async () => sideOption()!.click());
  expect(sideTab().getAttribute("aria-selected")).toBe("true");
  expect(sideTab().id).not.toBe(sideTabId);
  expect(sideInput().value).toBe("");
  expect(main.value).toBe("保留正文\n");
  expect(button("查看 keep.png", main.form!).title).toBe("keep.png");
  expect(activateWorkspaceThread).not.toHaveBeenCalled();
  expect(submitMessage).not.toHaveBeenCalled();
  expect(sendSideChat).not.toHaveBeenCalled();
});

test("the project /side action is unavailable in a temporary chat", async () => {
  vi.mocked(getWorkspace).mockResolvedValue({
    path: "scratch",
    name: "临时聊天",
    kind: "projectless",
  });
  await renderApp();
  await act(async () => {
    const input = mainInput();
    input.focus();
    editTextarea(input, "/");
  });
  expect(mainInput().value).toBe("/");
  const options = [...host.querySelectorAll('#main-chat-pane [role="option"]')];
  expect(options.some((option) => option.textContent?.trim() === "侧边聊天")).toBe(false);
  expect(host.querySelector("#project-tools-panel")).toBeNull();
  expect(submitMessage).not.toHaveBeenCalled();
});

// Settings keeps Chat mounted; navigation must restore text across actual remounts.
test("keeps a large thread warm for quick returns and restores its draft after idle eviction", async () => {
  vi.useFakeTimers();
  let state!: ReturnType<typeof useWindowWorkspace>;
  function Workbench() {
    state = useWindowWorkspace();
    return <Home {...state} />;
  }
  let reads = 0;
  vi.mocked(getConversationHistory).mockImplementation(async (path) => {
    if (route.get(path) !== "a1") return [];
    reads++;
    // Keep the large payload outside the first paint window.
    return Array.from({ length: 14 }, (_, i) => ({
      threadId: "a1",
      turnId: String(i),
      prompt: "part " + i,
      status: "completed" as const,
      events: [],
      ...(i === 0 && {
        imageAttachments: [{ name: "a.png", index: 0, url: "x".repeat(13 * 1024 * 1024) }],
      }),
    }));
  });
  const activate = (id: string) =>
    act(async () => {
      expect(await state.onActivate(id)).toBe(true);
    });
  try {
    await act(async () => root.render(<Workbench />));
    await act(async () => editTextarea(mainInput(), "saved draft"));
    await activate("a2");
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    await activate("a1");
    await act(async () => {
      vi.advanceTimersByTime(11000);
    });
    expect(reads).toBe(1);
    expect(mainInput().value).toBe("saved draft");
    await activate("a2");
    await act(async () => {
      vi.advanceTimersByTime(11000);
    });
    await activate("a1");
    expect(reads).toBe(2);
    expect(mainInput().value).toBe("saved draft");
    expect(submitMessage).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("main drafts follow the confirmed workspace and thread, never the blank selection", async () => {
  let state!: ReturnType<typeof useWindowWorkspace>;
  function DraftHarness() {
    state = useWindowWorkspace();
    return <Home {...state} />;
  }
  await act(async () => root.render(<DraftHarness />));
  const activate = (id: string | null) =>
    act(async () => {
      expect(await state.onActivate(id)).toBe(true);
    });
  const open = (path: string) => act(async () => state.onOpenProject(path, "a1"));
  const atlasDraft = "  Atlas a1\n第二行";
  await act(async () => editTextarea(mainInput(), atlasDraft));
  await activate("a2");
  expect(mainInput().value).toBe("");
  await act(async () => editTextarea(mainInput(), "Atlas a2"));
  await activate("a1");
  expect(mainInput().value).toBe(atlasDraft);

  await open("b");
  expect(state.workspace?.path).toBe("b");
  expect(state.navigation?.activeThreadId).toBe("a1");
  expect(mainInput().value).toBe("");
  await act(async () => editTextarea(mainInput(), "Birch a1"));
  const selection = Promise.withResolvers<ReturnType<typeof catalog>>();
  vi.mocked(listWorkspaceThreads).mockReturnValueOnce(selection.promise);
  const historyReads = vi.mocked(getConversationHistory).mock.calls.length;
  await open("a");
  expect(state.workspace?.path).toBe("a");
  expect(mainInput().value).toBe("");
  await act(async () => editTextarea(mainInput(), "typed before binding"));
  expect(mainInput().value).toBe("typed before binding");
  expect(
    mainInput().form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled,
  ).toBe(true);
  expect(
    mainInput().form?.querySelector<HTMLButtonElement>(".composer-permission-trigger")?.disabled,
  ).toBe(true);
  expect(host.querySelectorAll("#main-chat-pane textarea")).toHaveLength(1);
  expect(getConversationHistory).toHaveBeenCalledTimes(historyReads);
  expect(submitMessage).not.toHaveBeenCalled();
  await act(async () => selection.resolve(catalog("a")));
  expect(mainInput().value).toBe(atlasDraft + "\ntyped before binding");
  expect(host.querySelectorAll("#main-chat-pane textarea")).toHaveLength(1);
  expect(getConversationHistory).toHaveBeenCalledTimes(historyReads);

  await activate(null);
  expect(mainInput().value).toBe("");
  await act(async () => editTextarea(mainInput(), "blank draft"));
  await act(async () => {
    expect(await state.onActivate("a2")).toBe(false);
  });
  expect(mainInput().value).toBe("blank draft");
  await act(async () => editTextarea(mainInput(), ""));
  const flight = Promise.withResolvers<ReturnType<typeof catalog>>();
  vi.mocked(activateWorkspaceThread).mockReturnValueOnce(flight.promise);
  let switchResult!: Promise<boolean>;
  await act(async () => {
    switchResult = state.onActivate("a2");
  });
  await act(async () => editTextarea(mainInput(), "typed on outgoing blank"));
  await act(async () => {
    route.set("a", "a2");
    flight.resolve(catalog("a"));
    expect(await switchResult).toBe(true);
  });
  expect(mainInput().value).toBe("Atlas a2");
  await activate(null);
  expect(mainInput().value).toBe("typed on outgoing blank");
  await act(async () => editTextarea(mainInput(), ""));
  await activate("a1");
  expect(mainInput().value).toBe(atlasDraft + "\ntyped before binding");
  await open("b");
  expect(mainInput().value).toBe("Birch a1");
});

// A mounted composer alone cannot show whether submission left stale text in the window cache.
test("a rejected send keeps the thread draft on revisit and an accepted send clears it", async () => {
  // The desktop transport fans out events to all mounted chats; each owns its request filter.
  const listeners = new Set<Parameters<typeof subscribeConversation>[0]>();
  vi.mocked(subscribeConversation).mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  await renderApp();
  const send = () =>
    click(mainInput().form!.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  const text = "保留到提交被接受";
  await act(async () => editTextarea(mainInput(), text));
  vi.mocked(submitMessage).mockRejectedValueOnce(new Error("rejected before turn start"));
  await send();
  expect(mainInput().value).toBe(text);
  await selectSidebarRow(button("a2"));
  await selectSidebarRow(button("a1"));
  expect(mainInput().value).toBe(text);

  await send();
  expect(button("a2").disabled).toBe(true);
  const { requestId, workspacePath } = vi.mocked(submitMessage).mock.lastCall![0];
  const emit = (type: "turn" | "completed") =>
    act(async () => {
      for (const notify of listeners)
        notify({
          requestId,
          workspacePath,
          event: { type, threadId: "a1", turnId: "accepted-turn" },
        });
    });
  await emit("turn");
  expect(mainInput().value).toBe("");
  await emit("completed");
  await selectSidebarRow(button("a2"));
  await selectSidebarRow(button("a1"));
  expect(mainInput().value).toBe("");
});

test.each([
  { entry: "sidebar", result: "confirmed" },
  { entry: "menu", result: "confirmed" },
  { entry: "sidebar", result: "rejected" },
  { entry: "menu", result: "mismatch" },
])(
  "$entry New Chat waits for the host while the first-thread list refresh is pending ($result)",
  async ({ entry, result }) => {
    route.set("a", null);
    const listeners = new Set<(event: DesktopConversationEvent) => void>();
    const receive = (event: DesktopConversationEvent) =>
      listeners.forEach((listener) => listener(event));
    vi.mocked(subscribeConversation).mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    await renderApp();
    const oldComposer = mainInput();
    await act(async () => editTextarea(oldComposer, "first submitted prompt"));
    await click(oldComposer.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    const refresh = Promise.withResolvers<ReturnType<typeof catalog>>();
    const selection = Promise.withResolvers<ReturnType<typeof catalog>>();
    vi.mocked(listWorkspaceThreads)
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(refresh.promise);
    vi.mocked(activateWorkspaceThread).mockReturnValueOnce(selection.promise);
    route.set("a", "a1");
    const { workspacePath, requestId } = vi.mocked(submitMessage).mock.lastCall![0];
    await act(async () => {
      receive({
        workspacePath,
        requestId,
        event: { type: "delta", threadId: "a1", turnId: "t1", text: "first reply" },
      });
    });
    await act(async () => {
      receive({
        workspacePath,
        requestId,
        event: { type: "completed", threadId: "a1", turnId: "t1" },
      });
    });
    expect(transcript()?.textContent).toContain("first submitted prompt");
    expect(transcript()?.textContent).not.toContain("回复已完成");
    expect(transcript()?.querySelector('[aria-label="复制回复"]')).not.toBeNull();
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(3);
    if (entry === "sidebar") await click(button("新聊天"));
    else {
      await click(button("文件"));
      await click(host.querySelector<HTMLButtonElement>('[role="menu"] button')!);
    }
    expect(activateWorkspaceThread).toHaveBeenCalledExactlyOnceWith({
      workspacePath: "a",
      threadId: null,
    });
    expect(mainInput()).toBe(oldComposer);
    expect(document.activeElement).not.toBe(oldComposer);

    const stale = catalog("a");
    await act(async () => {
      if (result === "confirmed") {
        route.set("a", null);
        selection.resolve(catalog("a"));
      } else if (result === "rejected") selection.reject(new Error("workspace busy"));
      else selection.resolve(stale);
    });
    await act(async () => refresh.resolve(stale));
    if (result === "confirmed") {
      expect(mainInput()).not.toBe(oldComposer);
      expect(transcript()?.textContent).not.toContain("first submitted prompt");
      expect(getConversationHistory).toHaveBeenCalledTimes(2);
      expect(button("Atlas").getAttribute("aria-current")).toBe("page");
      expect(document.activeElement).toBe(mainInput());
    } else {
      expect(mainInput()).toBe(oldComposer);
      expect(transcript()?.textContent).toContain("first submitted prompt");
      expect(getConversationHistory).toHaveBeenCalledOnce();
      expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
        "切换对话失败",
      );
      expect(document.activeElement).not.toBe(oldComposer);
    }
  },
);

test("a closed side-chat draft blocks cross-project history and keeps the main image lock independent", async () => {
  await renderApp();
  await click(button("Birch"));
  await click(button("Atlas"));
  await click(button("显示标签页"));
  await click(button("侧边聊天", host.querySelector(".tools-cards")!));
  const draft = sideInput();
  await act(async () => editTextarea(draft, "unsent project side chat"));
  await click(button("关闭右侧栏"));
  expect(draft.closest<HTMLElement>(".project-tools")?.hidden).toBe(true);
  expect(button("Birch").disabled).toBe(true);
  expect(button("后退").disabled).toBe(true);
  expect(await shortcut("ArrowLeft", "altKey")).toBe(false);
  expect(await shortcut("o", "ctrlKey")).toBe(false);
  expect(openSavedProject).toHaveBeenCalledTimes(2);
  expect(selectWorkspace).not.toHaveBeenCalled();
  expect(button("新聊天").disabled).toBe(false);
  await selectSidebarRow(button("a2"));
  expect(button("后退").disabled).toBe(false);
  await click(button("后退"));
  expect(button("后退").disabled).toBe(true);
  expect(button("前进").disabled).toBe(false);
  expect(sideInput()).toBe(draft);
  expect(draft.value).toBe("unsent project side chat");

  await act(async () => editTextarea(mainInput(), "independent main draft"));
  expect(button("新聊天").disabled).toBe(true);
  expect(host.querySelector(".project-bar")?.textContent).not.toMatch(/发送或清空.*草稿/);
  expect(mainInput().value).toBe("independent main draft");
  await act(async () => editTextarea(mainInput(), ""));
  expect(button("新聊天").disabled).toBe(false);
  expect(button("后退").disabled).toBe(true);

  const picked = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "kept.png", {
    type: "image/png",
  });
  const picker = host.querySelector<HTMLInputElement>('#main-chat-pane input[type="file"]')!;
  Object.defineProperty(picker, "files", { value: [picked] });
  const read = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  class DeferredReader extends FileReader {
    override readAsDataURL(blob: Blob) {
      this.addEventListener("loadend", () => loaded.resolve(), { once: true });
      void read.promise.then(() => super.readAsDataURL(blob));
    }
  }
  vi.stubGlobal("FileReader", DeferredReader);
  await act(async () => picker.dispatchEvent(new Event("change", { bubbles: true })));
  const reply = Promise.withResolvers<Awaited<ReturnType<typeof sendSideChat>>>();
  vi.mocked(sendSideChat).mockReturnValueOnce(reply.promise);
  await click(button("显示标签页"));
  await click(draft.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  await click(button("关闭右侧栏"));
  expect(sendSideChat).toHaveBeenCalledExactlyOnceWith({
    conversationId: expect.any(String),
    expectedThreadId: null,
    permissionMode: "read-only",
    requestId: expect.any(String),
    workspacePath: "a",
    text: "unsent project side chat",
  });
  expect(button("后退").disabled).toBe(true);
  await act(async () => reply.resolve({ text: "answered" }));
  expect(draft.value).toBe("");
  // Side-chat release happens while the main FileReader is still pending.
  expect(button("新聊天").disabled).toBe(true);
  expect(button("后退").disabled).toBe(true);
  await act(async () => {
    read.resolve();
    await loaded.promise;
  });
  expect(button("查看 kept.png", mainInput().form!).title).toBe("kept.png");
  expect(button("后退").disabled).toBe(true);
  await click(button("移除 kept.png"));
  expect(button("后退").disabled).toBe(false);
  await click(button("后退"));
  expect(host.querySelector(".workspace-title")?.textContent).toBe("Birch");
  expect(draft.isConnected).toBe(false);
});

test("side-chat editing continues during asynchronous project navigation without sending", async () => {
  await renderApp();
  await click(button("显示标签页"));
  await click(button("侧边聊天", host.querySelector(".tools-cards")!));
  const draft = sideInput();
  const folder = Promise.withResolvers<null>();
  vi.mocked(selectWorkspace).mockReturnValueOnce(folder.promise);
  expect(await shortcut("o", "ctrlKey")).toBe(true);
  expect(draft.readOnly || draft.disabled).toBe(false);
  await act(async () => editTextarea(draft, "during transition"));
  expect(draft.value).toBe("during transition");
  expect(draft.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
    true,
  );
  await act(async () => folder.resolve(null));
  expect(sideInput()).toBe(draft);
  expect(draft.readOnly).toBe(false);
  await act(async () => editTextarea(draft, "accepted after cancel"));
  expect(draft.value).toBe("accepted after cancel");
  expect(button("Birch").disabled).toBe(true);
});

test("new-chat pickers filter local targets and carry only the text draft to an explicitly blank project route", async () => {
  route.set("a", null);
  await renderApp();
  expect(getProjectThreads).toHaveBeenCalledExactlyOnceWith("b");
  const birch = host.querySelector<HTMLButtonElement>('button[aria-label="Birch 的会话"]')!;
  await click(birch);
  await click(birch);
  await click(birch);
  expect(getProjectThreads).toHaveBeenCalledTimes(1);
  const picker = () => host.querySelector(".project-location")!;
  const dialog = () => picker().querySelector('[role="dialog"]')!;
  async function filter(text: string) {
    const input = dialog().querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await act(async () => editTextarea(mainInput(), "keep this draft"));
  const location = button("此计算机", picker());
  const bounds = vi
    .spyOn(location, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(80, innerHeight - 120, 100, 30));
  await click(location);
  const popup = dialog() as HTMLElement;
  expect(popup.style.top).toBe(`${innerHeight - 86}px`);
  expect(popup.style.bottom).toBe("");
  expect(popup.style.maxHeight).toBe("80px");
  bounds.mockRestore();
  await filter("cloud");
  expect(dialog().textContent).toContain("在浏览器中打开");
  await filter("unknown-location");
  expect(dialog().textContent).toContain("没有匹配的位置");
  await filter("本地");
  await click(button("此计算机✓", dialog()));
  await click(button("Atlas", picker()));
  vi.mocked(selectWorkspace).mockResolvedValueOnce(projects[0]!); // native cancellation returns current
  await click(button("＋ 新建项目", dialog()));
  expect(selectWorkspace).toHaveBeenCalledWith({ threadId: null });
  expect(mainInput().value).toBe("keep this draft");
  await click(button("Atlas", picker()));
  await filter("BIR");
  expect(dialog().textContent).not.toContain("Atlas");
  await click(button("Birch · b", dialog()));
  expect(openSavedProject).toHaveBeenCalledWith("b", null);
  expect(getProjectThreads).toHaveBeenCalledTimes(1);
  expect(listWorkspaceThreads).toHaveBeenLastCalledWith("b");
  expect(button("Birch", picker())).toBeTruthy();
  expect(mainInput().value).toBe("keep this draft");
  expect(activateWorkspaceThread).not.toHaveBeenCalled();
  expect(submitMessage).not.toHaveBeenCalled();
});

test("local worktree chooser waits for a verified branch and carries text only after the target is ready", async () => {
  route.set("a", null);
  const base = { ref: "refs/heads/topic/spec", oid: "a".repeat(40) };
  const destination = { path: "worktree", name: "Atlas worktree" };
  const preparation = {
    status: "review" as const,
    initialization: "环境初始化已完成。",
    relativePath: ".codex/environments/environment.toml",
    text: '[setup]\nscript = "Write-Output <script>not executed</script>"',
  };
  const creation = Promise.withResolvers<{
    workspace: typeof destination;
    preparation: typeof preparation;
  }>();
  vi.mocked(getLocalChatWorktreeOptions).mockResolvedValue({ branches: [base], truncated: false });
  vi.mocked(createLocalChatWorktree)
    .mockResolvedValueOnce(null)
    .mockReturnValueOnce(creation.promise);
  const proto = HTMLDialogElement.prototype;
  const showModal = Object.getOwnPropertyDescriptor(proto, "showModal");
  Object.defineProperty(proto, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  try {
    await renderApp();
    await act(async () => editTextarea(mainInput(), "worktree draft"));
    const picker = () => host.querySelector(".project-location")!;
    const dialog = () => picker().querySelector("dialog")!;
    async function choose(prepare = false) {
      await click(button("此计算机", picker()));
      const worktree = button("新建本地工作树", picker());
      await click(worktree);
      expect(dialog().open).toBe(true);
      expect((document.activeElement as HTMLElement)?.textContent).toBe("取消");
      expect(dialog().textContent).toContain("不运行设置脚本");
      expect(button("创建并打开", dialog()).disabled).toBe(true);
      await act(async () => {
        const select = dialog().querySelector("select")!;
        select.value = base.ref;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      if (prepare) {
        for (const [index, value] of [
          [1, "origin"],
          [2, "setup"],
        ] as const) {
          const field = dialog().querySelectorAll("select")[index]!;
          await act(async () => {
            field.value = value;
            field.dispatchEvent(new Event("change", { bubbles: true }));
          });
        }
      }
      await click(button("创建并打开", dialog()));
    }
    await choose();
    expect(dialog()).toBeNull();
    expect(mainInput().value).toBe("worktree draft");
    expect((document.activeElement as HTMLElement)?.textContent).toBe("此计算机");
    await choose(true);
    expect(getLocalChatWorktreeOptions).toHaveBeenCalledWith("a");
    expect(createLocalChatWorktree).toHaveBeenNthCalledWith(1, { workspacePath: "a", base });
    expect(createLocalChatWorktree).toHaveBeenLastCalledWith({
      workspacePath: "a",
      base,
      steps: { fetchRemote: "origin", environmentAction: { id: "setup", revision: "saved" } },
    });
    expect(button("创建并打开", dialog()).disabled).toBe(true);
    expect(button("发送").disabled).toBe(true);
    expect(submitMessage).not.toHaveBeenCalled();
    await act(async () => creation.resolve({ workspace: destination, preparation }));
    expect(openSavedProject).not.toHaveBeenCalled();
    expect(button("Atlas worktree", picker())).toBeTruthy();
    const setup = host.querySelector(".local-preparation")!;
    expect(setup.querySelector("summary")?.textContent).toContain("环境初始化已完成");
    expect(setup.querySelector("pre")?.textContent).toBe(preparation.text);
    expect(setup.querySelector("script")).toBeNull();
    const terminalPanel = () => host.querySelector<HTMLElement>('[data-tool-panel="terminal"]');
    const toolsPane = () => host.querySelector<HTMLElement>("#project-tools-panel")!;
    expect(terminalPanel()).toBeNull();
    await act(async () => setup.querySelector("summary")!.click());
    expect(setup.querySelector("details")?.open).toBe(true);
    await click(button("在该工作树打开终端", setup));
    const panel = terminalPanel()!;
    expect(panel.hidden).toBe(false);
    expect(
      panel.querySelector("[data-terminal-workspace]")?.getAttribute("data-terminal-workspace"),
    ).toBe(destination.path);
    await click(button("关闭右侧栏", toolsPane()));
    expect(toolsPane().hidden).toBe(true);
    await click(button("在该工作树打开终端", setup));
    expect(terminalPanel()).toBe(panel);
    expect(toolsPane().hidden).toBe(false);
    await click(button("关闭终端标签", toolsPane()));
    expect(terminalPanel()).toBeNull();
    expect(submitMessage).not.toHaveBeenCalled();
    expect(mainInput().value).toBe("worktree draft");
    await click(button("发送"));
    expect(submitMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workspacePath: destination.path,
        expectedThreadId: null,
        text: "worktree draft",
      }),
    );
  } finally {
    if (showModal) Object.defineProperty(proto, "showModal", showModal);
    else Reflect.deleteProperty(proto, "showModal");
  }
});

test("projectless handoff preserves the draft and offers a URL-only launcher", async () => {
  const listeners = new Set<Parameters<typeof subscribeConversation>[0]>();
  vi.mocked(subscribeConversation).mockImplementation((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  route.set("a", null);
  vi.mocked(startLocalChat).mockResolvedValue({
    kind: "projectless",
    name: "不在项目中工作",
    path: "local-chat:fixture",
    selectedLocalThreadId: null,
  });
  await renderApp();
  await act(async () => editTextarea(mainInput(), "temporary draft"));
  await click(button("Atlas", host.querySelector(".project-location")!));
  await click(button("不在项目中工作", host.querySelector(".target-popup")!));
  expect(mainInput().value).toBe("temporary draft");
  expect(listWorkspaceThreads).not.toHaveBeenCalledWith("local-chat:fixture");
  expect(button("后退").disabled).toBe(true);
  expect(button("前进").disabled).toBe(true);
  expect(host.querySelector(".workspace-title")?.textContent).toBe("本地聊天");
  const tabsToggle = button("显示标签页");
  expect(tabsToggle.getAttribute("aria-expanded")).toBe("false");
  expect(tabsToggle.hasAttribute("aria-controls")).toBe(false);
  expect(host.querySelector(".project-tools")).toBeNull();
  const launcherShortcut = new KeyboardEvent("keydown", {
    key: "B",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => mainInput().dispatchEvent(launcherShortcut));
  expect(launcherShortcut.defaultPrevented).toBe(true);
  const tabsPanel = document.getElementById(tabsToggle.getAttribute("aria-controls")!)!;
  expect(tabsToggle.getAttribute("aria-expanded")).toBe("true");
  expect(tabsPanel.hidden).toBe(false);
  expect(tabsPanel.querySelector('input[type="search"]')?.getAttribute("aria-label")).toBe(
    "输入网址",
  );
  expect(tabsPanel.querySelector(".tools-cards, .thread-summary-trigger")).toBeNull();
  await click(tabsToggle);
  expect(tabsPanel.isConnected).toBe(false);
  expect(mainInput().value).toBe("temporary draft");
  expect(host.querySelector(".sidebar-workspace-list")?.textContent).not.toContain(
    "不在项目中工作",
  );
  expect(submitMessage).not.toHaveBeenCalled();
  await click(button("发送"));
  expect(submitMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      workspacePath: "local-chat:fixture",
      expectedThreadId: null,
      permissionMode: "request-approval",
      text: "temporary draft",
    }),
  );
  // A confirmed local turn can park in the background and keep its draft.
  const { requestId, workspacePath } = vi.mocked(submitMessage).mock.lastCall![0];
  route.set(workspacePath, "a1");
  await act(async () => {
    for (const listener of listeners)
      listener({
        requestId,
        workspacePath,
        event: { type: "turn", threadId: "a1", turnId: "local-turn" },
      });
  });
  expect(button("新聊天").disabled).toBe(false);
  await act(async () => editTextarea(mainInput(), "still temporary"));
  expect(button("新聊天").disabled).toBe(false);
  vi.mocked(listSavedLocalChats).mockResolvedValue([{ id: "a1", title: "本地消息" }]);
  const projectReads = vi.mocked(listSavedProjects).mock.calls.length;
  await act(async () => publishDesktopCatalogChanged({ workspacePath, scope: "localChats" }));
  expect(listSavedProjects).toHaveBeenCalledTimes(projectReads);
  vi.mocked(startLocalChat).mockResolvedValue({
    kind: "projectless",
    name: "不在项目中工作",
    path: workspacePath,
    selectedLocalThreadId: "a1",
  });
  expect(button("后退").disabled).toBe(false);
  expect(await shortcut("ArrowLeft", "altKey")).toBe(true);
  expect(openSavedProject).toHaveBeenCalledExactlyOnceWith("a", null);
  expect(host.querySelector(".workspace-title")?.textContent).toBe("Atlas");
  expect(button("前进").disabled).toBe(false);
  const localReads = vi.mocked(listWorkspaceThreads).mock.calls.length;
  expect(host.querySelector('[aria-label="无项目会话"]')).toBeNull();
  await click(button("搜索项目和会话"));
  await click(button("本地消息", host.querySelector('[aria-label="侧栏搜索"]')!));
  await act(async () => {
    await vi.waitFor(() => expect(startLocalChat).toHaveBeenCalledWith("a1"));
  });
  expect(mainInput().value).toBe("still temporary");
  expect(listWorkspaceThreads).toHaveBeenCalledTimes(localReads);
});

test.each(["system", "builtin"] as const)(
  "cloud handoff confirms the fixed URL in the selected %s browser and preserves the draft",
  async (destination) => {
    window.localStorage.setItem("codexBun.browser.web", destination);
    window.localStorage.setItem(
      "codexBun.browser.rememberSites",
      destination === "builtin" ? "on" : "off",
    );
    route.set("a", null);
    const proto = HTMLDialogElement.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "showModal");
    Object.defineProperty(proto, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    });
    try {
      await renderApp();
      await act(async () => editTextarea(mainInput(), "private draft"));
      const picker = host.querySelector(".project-location")!;
      await click(button("此计算机", picker));
      await click(button("云端在浏览器中打开", picker));
      expect(openExternalHttpsLink).not.toHaveBeenCalled();
      expect(picker.querySelector("dialog")?.textContent).toContain("不会传到云端");
      await click(button("打开浏览器", picker));
      expect(openExternalHttpsLink).toHaveBeenCalledExactlyOnceWith(
        "https://chatgpt.com/codex",
        destination,
        destination === "builtin",
      );
      expect(mainInput().value).toBe("private draft");
      expect(submitMessage).not.toHaveBeenCalled();
      expect(openSavedProject).not.toHaveBeenCalled();
    } finally {
      window.localStorage.removeItem("codexBun.browser.web");
      window.localStorage.removeItem("codexBun.browser.rememberSites");
      if (original) Object.defineProperty(proto, "showModal", original);
      else Reflect.deleteProperty(proto, "showModal");
    }
  },
);

test("a pending thread switch keeps sidebar disclosure and settings usable", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof catalog>>();
  vi.mocked(activateWorkspaceThread).mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<App />));
  const sidebar = host.querySelector<HTMLElement>(".sidebar")!;
  const thread = [...sidebar.querySelectorAll<HTMLButtonElement>("button.sidebar-item-link")].find(
    (button) => button.textContent.trim() === "a2",
  )!;
  const disclosure = sidebar.querySelector<HTMLButtonElement>("button.sidebar-toggle")!;
  await selectSidebarRow(thread);
  expect(thread.disabled).toBe(false);
  await click(button("a3", sidebar));
  expect(host.querySelector(".project-bar")?.textContent).not.toContain("正在切换对话");
  expect(host.querySelector(".chat-transcript")?.getAttribute("aria-busy")).toBe("true");
  const outgoing = mainInput();
  expect(outgoing.disabled || outgoing.readOnly).toBe(false);
  await act(async () => editTextarea(outgoing, "draft for a1"));
  expect(outgoing.value).toBe("draft for a1");
  expect(outgoing.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(
    true,
  );
  expect(disclosure.disabled).toBe(false);
  await click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(await shortcut(",", "ctrlKey")).toBe(true);
  await waitForSettingsPage();
  expect(host.querySelector(".shell")?.hasAttribute("hidden")).toBe(true);
  await act(async () => {
    route.set("a", "a2");
    pending.resolve(catalog("a"));
  });
  expect(host.querySelector(".shell")?.hasAttribute("hidden")).toBe(true);
  expect(activateWorkspaceThread).toHaveBeenCalledOnce();
});

test("/mcp lists the current project locally and never submits a turn for results, empty or failed queries", async () => {
  route.set("a", null);
  await renderApp();
  const query = vi.mocked(listMcpDirectory);
  query
    .mockResolvedValueOnce([{ name: "alpha", tools: ["read"], unavailable: false }])
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("secret"));
  for (const [i, expected] of [
    "alpha：read",
    "没有已配置的 MCP 服务",
    "无法读取 MCP 工具目录",
  ].entries()) {
    await act(async () => {
      const input = mainInput();
      input.focus();
      editTextarea(input, "/mcp");
    });
    if (i === 0) {
      await act(async () => {
        mainInput().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
      });
    } else {
      await click(mainInput().form!.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    }
    expect(transcript()?.textContent).toContain(expected);
    expect(transcript()?.textContent).not.toContain("secret");
    expect(mainInput().value).toBe("");
    expect(submitMessage).not.toHaveBeenCalled();
  }
  expect(query.mock.calls).toEqual([["a"], ["a"], ["a"]]);
});

test.each(["empty", "error"])(
  "settled %s catalog offers Settings once, never while discovery is pending",
  async (outcome) => {
    const pending = Promise.withResolvers<[]>();
    vi.mocked(listComposerModels).mockReturnValueOnce(pending.promise);
    await renderApp();
    expect(host.querySelector("dialog[open]")).toBeNull();
    await act(async () => {
      if (outcome === "error") pending.reject(new Error("unavailable"));
      else pending.resolve([]);
    });
    const dialog = host.querySelector("dialog[open]")!;
    expect(dialog.textContent).toContain(outcome === "error" ? "未能读取模型列表" : "模型列表为空");
    await click(
      Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "前往模型配置")!,
    );
    await vi.waitFor(() =>
      expect(host.querySelector(".settings-center")?.textContent).toContain("供应商跟随 Codex"),
    );
    expect(host.querySelector(".settings-center input[type=url]")).toBeNull();
    expect(
      Array.from(host.querySelectorAll(".settings-center button")).some(
        (button) => button.getAttribute("aria-label") === "刷新模型",
      ),
    ).toBe(true);
    await act(async () => {
      host
        .querySelector(".settings-center")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("dialog[open]")).toBeNull();
    expect(submitMessage).not.toHaveBeenCalled();
  },
);

test("the Home rail and native caption arrows visit usage without losing the current chat", async () => {
  await renderApp();
  expect(usageRead).not.toHaveBeenCalled();
  const input = mainInput();
  await click(button("用量统计"));
  expect(host.querySelector(".usage-page h1")?.textContent).toBe("用量统计");
  expect(host.querySelector(".usage-page")?.textContent).toContain("0.75 秒");
  expect(host.querySelector(".usage-page")?.textContent).toContain("0.012345");
  const range = host.querySelector<HTMLSelectElement>(".usage-actions select")!;
  await act(async () => {
    range.value = "30";
    range.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.querySelector(".usage-page")?.textContent).toContain("1.75 秒");
  expect(host.querySelector(".usage-page")?.textContent).toContain("2 个回合样本");
  expect(host.querySelectorAll(".usage-page figure svg")).toHaveLength(2);
  expect(button("前进").disabled).toBe(true);
  await click(button("后退"));
  expect(host.querySelector(".usage-page")).toBeNull();
  expect(mainInput()).toBe(input);
  await click(button("前进"));
  expect(host.querySelector(".usage-page")).not.toBeNull();
  expect(usageRead).toHaveBeenCalledTimes(1);
  await click(button("刷新", host.querySelector(".usage-page")!));
  expect(usageRead).toHaveBeenCalledTimes(2);
  const form = host.querySelector<HTMLFormElement>(".usage-pricing-form")!;
  await act(async () => {
    for (const [name, value] of Object.entries({
      provider: "fixture",
      model: "fixture-model",
      input: "10",
      cached: "0",
      cacheWrite: "20",
      output: "30",
    })) {
      form.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value;
    }
    form.requestSubmit();
  });
  expect(usageWrite).toHaveBeenCalledExactlyOnceWith({
    provider: "fixture",
    model: "fixture-model",
    rates: { input: 10, cached: 0, cacheWrite: 20, output: 30 },
  });
  expect(usageRead).toHaveBeenCalledTimes(3);
  await click(button("返回工作区"));
});

test.each(["pointer", "keyboard"] as const)(
  "/usage opens local statistics via %s without sending or leaving the read-only thread",
  async (method) => {
    await renderApp();
    const input = mainInput();
    const permission = input.form!.querySelector(".composer-permission-trigger");
    expect(permission?.textContent).toContain("只读");

    await act(async () => {
      input.focus();
      editTextarea(input, "保留草稿\n/us");
    });
    const option = [...host.querySelectorAll<HTMLElement>('#main-chat-pane [role="option"]')].find(
      (row) => row.textContent?.includes("查看本机记录的 Token 用量"),
    );
    expect(option).toBeDefined();
    if (method === "pointer") await act(async () => option!.click());
    else {
      expect(option?.getAttribute("aria-selected")).toBe("true");
      const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      await act(async () => input.dispatchEvent(enter));
      expect(enter.defaultPrevented).toBe(true);
    }

    expect(host.querySelector(".usage-page h1")?.textContent).toBe("用量统计");
    expect(usageRead).toHaveBeenCalledTimes(1);
    await click(button("返回工作区"));
    expect(host.querySelector(".usage-page")).toBeNull();
    expect(mainInput()).toBe(input);
    expect(input.value).toBe("保留草稿\n");
    expect(permission?.textContent).toContain("只读");
    expect(route.get("a")).toBe("a1");
    expect(activateWorkspaceThread).not.toHaveBeenCalled();
    expect(submitMessage).not.toHaveBeenCalled();
  },
);

test("submitting the exact /usage command works in a projectless chat", async () => {
  vi.mocked(getWorkspace).mockResolvedValue({
    path: "scratch",
    name: "临时聊天",
    kind: "projectless",
  });
  await renderApp();
  const input = mainInput();
  await act(async () => editTextarea(input, "/usage"));
  await act(async () => input.form!.requestSubmit());
  expect(host.querySelector(".usage-page h1")?.textContent).toBe("用量统计");
  await click(button("返回工作区"));
  expect(mainInput()).toBe(input);
  expect(input.value).toBe("");
  expect(submitMessage).not.toHaveBeenCalled();
});

test("a pending thread switch blocks /usage activation and message submission", async () => {
  await renderApp();
  const input = mainInput();
  await act(async () => editTextarea(input, "/usage"));
  const selection = Promise.withResolvers<ReturnType<typeof catalog>>();
  vi.mocked(activateWorkspaceThread).mockReturnValueOnce(selection.promise);
  await selectSidebarRow(button("a2"));
  expect(
    mainInput().form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled,
  ).toBe(true);
  await act(async () => input.form!.requestSubmit());
  expect(input.value).toBe("/usage");
  expect(host.querySelector(".usage-page")).toBeNull();
  expect(usageRead).not.toHaveBeenCalled();
  expect(submitMessage).not.toHaveBeenCalled();
  route.set("a", "a2");
  await act(async () => selection.resolve(catalog("a")));
});
