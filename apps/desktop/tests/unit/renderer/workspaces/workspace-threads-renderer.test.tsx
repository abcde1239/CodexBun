// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { useWindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import { useWorkspaceThreads } from "@renderer/features/workspaces/hooks/useWorkspaceThreads";
import { useExpandedProjectThreads } from "@renderer/features/workspaces/hooks/useExpandedProjectThreads";
import { publishDesktopCatalogChanged } from "@renderer/services/workspaces/desktopCatalog";
import {
  activateWorkspaceThread,
  getWorkspaceThreadSnapshot,
  getProjectThreads,
  getWorkspace,
  listSavedLocalChats,
  listSavedProjects,
  listWorkspaceThreads,
  selectWorkspace,
} from "@renderer/services/workspaces/workspace";
import type { ProjectRoute, WorkspaceThreads } from "@shared/workspace/workspace.ts";

vi.mock("@renderer/services/workspaces/workspace", () => ({
  activateWorkspaceThread: vi.fn(),
  getWorkspaceThreadSnapshot: vi.fn(),
  getProjectThreads: vi.fn(),
  getWorkspace: vi.fn(),
  listSavedLocalChats: vi.fn(),
  listSavedProjects: vi.fn(),
  listWorkspaceThreads: vi.fn(),
  selectWorkspace: vi.fn(),
}));
const legacyRequest = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request: { getWorkspaceThreadSnapshot: legacyRequest } }),
}));

const snapshot = (path: string, selected = 1): WorkspaceThreads => ({
  activeThreadId: `${path}${selected}`,
  threads: [1, 2].map((n) => ({ id: `${path}${n}`, title: `会话 ${n}` })),
});
let current: ReturnType<typeof useWorkspaceThreads>;
function Probe({ path }: { path: string }) {
  current = useWorkspaceThreads(path);
  return null;
}
let root: ReturnType<typeof createRoot>;
const render = (path: string) =>
  act(async () => {
    root.render(<Probe path={path} />);
  });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  root = createRoot(document.createElement("div"));
  vi.mocked(getWorkspaceThreadSnapshot).mockResolvedValue(null);
  vi.mocked(listWorkspaceThreads).mockImplementation(async (path) => snapshot(path));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

test.each(["resolve", "reject"] as const)(
  "late %s from A cannot finish or unlock B’s activation",
  async (outcome) => {
    const a = Promise.withResolvers<WorkspaceThreads>(),
      b = Promise.withResolvers<WorkspaceThreads>();
    vi.mocked(activateWorkspaceThread)
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise);
    await render("A");
    act(() => {
      void current.activate("A2");
    });
    await render("B");
    expect(current.switching).toBe(false);
    expect(current.navigation).toEqual(snapshot("B"));
    act(() => {
      void current.activate("B2");
    });
    await act(async () => {
      if (outcome === "resolve") a.resolve(snapshot("A", 2));
      else a.reject(new Error("obsolete A error"));
    });
    expect(current.navigation).toEqual(snapshot("B"));
    expect(current.switching).toBe(true);
    expect(current.selectionVersion).toBe(0);
    expect(current.navigationError).toBe("");
    await act(async () => b.resolve(snapshot("B", 2)));
    expect(current.navigation).toEqual(snapshot("B", 2));
    expect(current.switching).toBe(false);
    expect(current.selectionVersion).toBe(1);
  },
);

test("reports the current RPC failure, keeps selection, and clears the error on retry", async () => {
  vi.mocked(listWorkspaceThreads).mockRejectedValueOnce(new Error("catalog unreadable"));
  await render("A");
  expect(current.navigationError).toContain("catalog unreadable");
  await act(() => current.refresh());
  const activate = current.activate;
  vi.mocked(activateWorkspaceThread).mockRejectedValueOnce(new Error("workspace busy"));
  await act(() => current.activate("A2"));
  expect(current.navigationError).toContain("workspace busy");
  expect(current.navigation).toEqual(snapshot("A"));
  expect(current.switching).toBe(false);
  expect(current.activate).toBe(activate);
  vi.mocked(activateWorkspaceThread).mockResolvedValueOnce(snapshot("A", 2));
  await act(() => current.activate("A2"));
  expect(current.navigationError).toBe("");
});

test.each(["switch", "cancel"] as const)(
  "folder picker %s keeps the visible history safe from focus-triggered stale reads",
  async (outcome) => {
    const active = { path: "A", name: "Original project" };
    const added = { path: "B", name: "Existing Codex project" };
    const imported = {
      activeThreadId: null,
      threads: [{ id: "old", title: "Existing Codex chat" }],
    };
    const stale = Promise.withResolvers<WorkspaceThreads>();
    const pick = Promise.withResolvers<ProjectRoute>();
    const recovered = Promise.withResolvers<WorkspaceThreads>();
    vi.mocked(getWorkspace).mockResolvedValue(active);
    vi.mocked(listSavedProjects).mockResolvedValue({ projects: [active], registeredCount: 1 });
    vi.mocked(listSavedLocalChats).mockResolvedValue([]);
    vi.mocked(selectWorkspace).mockReturnValue(pick.promise);
    vi.mocked(listWorkspaceThreads)
      .mockResolvedValueOnce(snapshot("A"))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(recovered.promise);
    let windowState!: ReturnType<typeof useWindowWorkspace>;
    function MainWindow() {
      windowState = useWindowWorkspace();
      return null;
    }
    await act(async () => root.render(<MainWindow />));
    expect(windowState.navigation).toEqual(snapshot("A"));
    await act(async () => {
      void windowState.refresh();
    });
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(2);
    let selection!: ReturnType<typeof windowState.choose>;
    await act(async () => {
      selection = windowState.choose();
    });
    expect(windowState.selecting).toBe(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(2);
    expect(windowState.navigation).toEqual(snapshot("A"));
    await act(async () => {
      pick.resolve(outcome === "switch" ? added : active);
      await selection;
    });
    // Do not wait for the obsolete response before discovering the current project.
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(3);
    const next = outcome === "switch" ? added : active;
    expect(listWorkspaceThreads).toHaveBeenLastCalledWith(next.path);
    await act(async () => stale.reject(new Error("项目已切换，请重新打开项目工具。")));
    expect(windowState.navigationError).toBe("");
    await act(async () => recovered.resolve(outcome === "switch" ? imported : snapshot("A")));
    expect(windowState.workspace).toEqual(next);
    expect(windowState.navigation).toEqual(outcome === "switch" ? imported : snapshot("A"));
    expect(windowState.navigationError).toBe("");
  },
);

test("catalog notices refresh matching foreground and expanded lists without remounting", async () => {
  const pending = Promise.withResolvers<WorkspaceThreads>();
  vi.mocked(getProjectThreads).mockImplementation(async (path) => snapshot(path));
  vi.mocked(getProjectThreads).mockReturnValueOnce(pending.promise);
  function Expanded({ path }: { path: string }) {
    const { catalog } = useExpandedProjectThreads(path);
    return <span>{catalog?.threads[0]?.title}</span>;
  }
  const container = document.createElement("div");
  const workbench = createRoot(container);
  try {
    await act(async () => {
      workbench.render(
        <>
          <Probe path="A" />
          <Expanded path="B" />
          <Expanded path="C" />
        </>,
      );
    });
    const [expandedB, expandedC] = container.querySelectorAll("span");
    const update = { ...snapshot("B"), threads: [{ id: "B1", title: "updated B" }] };
    vi.mocked(getProjectThreads).mockResolvedValueOnce(update);
    await act(async () => {
      for (let i = 0; i < 40; i++) publishDesktopCatalogChanged({ workspacePath: "B" });
    });
    expect(vi.mocked(getProjectThreads).mock.calls).toEqual([["B"], ["C"]]);
    await act(async () => pending.resolve(snapshot("B")));
    expect(expandedB?.textContent).toBe("updated B");
    expect(container.querySelectorAll("span")[0]).toBe(expandedB);
    expect(container.querySelectorAll("span")[1]).toBe(expandedC);
    expect(vi.mocked(getProjectThreads).mock.calls).toEqual([["B"], ["C"], ["B"]]);
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(1);

    const activate = Promise.withResolvers<WorkspaceThreads>();
    vi.mocked(activateWorkspaceThread).mockReturnValueOnce(activate.promise);
    act(() => void current.activate("A2"));
    await act(async () => publishDesktopCatalogChanged({ workspacePath: "A" }));
    expect(listWorkspaceThreads).toHaveBeenCalledTimes(1);
    const updated = { ...snapshot("A", 2), threads: [{ id: "A2", title: "updated A" }] };
    vi.mocked(listWorkspaceThreads).mockResolvedValueOnce(updated);
    await act(async () => activate.resolve(snapshot("A", 2)));
    expect(current.navigation).toEqual(updated);
    expect(current.selectionVersion).toBe(1);
    await act(async () => publishDesktopCatalogChanged({ workspacePath: "A" }));
    expect(current.selectionVersion).toBe(1);
  } finally {
    await act(async () => workbench.unmount());
  }
});

test("a confirmed empty list clears the preview, while list failure and a pending retry do not", async () => {
  const initial = Promise.withResolvers<WorkspaceThreads>();
  const retry = Promise.withResolvers<WorkspaceThreads>();
  vi.mocked(listWorkspaceThreads)
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(retry.promise);
  vi.mocked(getWorkspaceThreadSnapshot).mockResolvedValueOnce(snapshot("A"));
  await render("A");
  expect(listWorkspaceThreads).toHaveBeenCalledWith("A");
  expect(current.sidebarThreadPreview).toEqual(snapshot("A").threads);
  expect(current.navigation).toBeNull();
  await expect(current.activate("A2")).resolves.toBe(false);
  expect(activateWorkspaceThread).not.toHaveBeenCalled();

  await act(async () => initial.reject(new Error("catalog unreadable")));
  expect(current.sidebarThreadPreview).toEqual(snapshot("A").threads);
  expect(current.navigationError).toContain("catalog unreadable");
  act(() => {
    void current.refresh();
  });
  expect(current.sidebarThreadPreview).toEqual(snapshot("A").threads);
  expect(getWorkspaceThreadSnapshot).toHaveBeenCalledTimes(1);
  const empty = { activeThreadId: null, threads: [] };
  await act(async () => retry.resolve(empty));
  expect(current.navigation).toEqual(empty);
  expect(current.sidebarThreadPreview).toBeNull();
  expect(current.navigationError).toBe("");
});

test.each([snapshot("A"), { activeThreadId: null, threads: [] }])(
  "a late snapshot cannot overwrite the confirmed catalog %j",
  async (live) => {
    const cached = Promise.withResolvers<WorkspaceThreads>();
    vi.mocked(getWorkspaceThreadSnapshot).mockReturnValueOnce(cached.promise);
    vi.mocked(listWorkspaceThreads).mockResolvedValueOnce(live);
    await render("A");
    expect(getWorkspaceThreadSnapshot).toHaveBeenCalledWith("A");
    expect(current.navigation).toBe(live);
    await act(async () => cached.resolve(snapshot("stale")));
    expect(current.navigation).toBe(live);
    expect(current.sidebarThreadPreview).toBeNull();
  },
);

test("superseded previews cannot overwrite a later visit, including the same project path", async () => {
  const firstA = Promise.withResolvers<WorkspaceThreads>();
  const b = Promise.withResolvers<WorkspaceThreads>();
  const currentA = Promise.withResolvers<WorkspaceThreads>();
  vi.mocked(getWorkspaceThreadSnapshot)
    .mockReturnValueOnce(firstA.promise)
    .mockReturnValueOnce(b.promise)
    .mockReturnValueOnce(currentA.promise);
  vi.mocked(listWorkspaceThreads).mockReturnValue(new Promise(() => {}));
  await render("A");
  await render("B");
  await act(async () => b.resolve(snapshot("B")));
  expect(current.sidebarThreadPreview).toEqual(snapshot("B").threads);
  await render("A");
  expect(current.sidebarThreadPreview).toBeNull();
  await act(async () => currentA.resolve(snapshot("current A")));
  await act(async () => firstA.resolve(snapshot("stale A")));
  expect(current.sidebarThreadPreview).toEqual(snapshot("current A").threads);
  expect(current.navigation).toBeNull();
});

test("an in-flight initial preview cannot appear after a newer refresh starts", async () => {
  const cached = Promise.withResolvers<WorkspaceThreads>();
  vi.mocked(getWorkspaceThreadSnapshot).mockReturnValueOnce(cached.promise);
  vi.mocked(listWorkspaceThreads).mockReturnValue(new Promise(() => {}));
  await render("A");
  act(() => {
    void current.refresh();
  });
  await act(async () => cached.resolve(snapshot("stale")));
  expect(current.sidebarThreadPreview).toBeNull();
});

test.each([null, { activeThreadId: "unverified", threads: [] }])(
  "no usable preview leaves the normal list flow intact (%j)",
  async (cached) => {
    const live = Promise.withResolvers<WorkspaceThreads>();
    vi.mocked(getWorkspaceThreadSnapshot).mockResolvedValueOnce(cached);
    vi.mocked(listWorkspaceThreads).mockReturnValueOnce(live.promise);
    await render("A");
    expect(current.sidebarThreadPreview).toBeNull();
    expect(current.navigationError).toBe("");
    await act(async () => live.resolve(snapshot("A")));
    expect(current.navigation).toEqual(snapshot("A"));
  },
);

test("an older host's unknown-method reply is treated as no preview, not a list failure", async () => {
  const service = await vi.importActual<typeof import("@renderer/services/workspaces/workspace")>(
    "@renderer/services/workspaces/workspace",
  );
  legacyRequest.mockRejectedValueOnce(new Error("Unknown request method"));
  vi.mocked(getWorkspaceThreadSnapshot).mockImplementationOnce(service.getWorkspaceThreadSnapshot);
  await render("A");
  expect(legacyRequest).toHaveBeenCalledWith({ workspacePath: "A" });
  expect(current.sidebarThreadPreview).toBeNull();
  expect(current.navigation).toEqual(snapshot("A"));
  expect(current.navigationError).toBe("");
});
