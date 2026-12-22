// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Sidebar } from "@renderer/features/app/components/sidebar/Sidebar";
import * as platform from "@renderer/services/platform/electrobun";
import { sidebarPinsKey } from "@renderer/features/app/hooks/useSidebarPins";
import { ProjectOrganizationSettings } from "@renderer/features/settings/components/projects/ProjectOrganizationSettings";
import { projectOrganizationKey } from "@renderer/features/workspaces/state/projectOrganization";

const projects = [
  { path: "/alpha", name: "Atlas" },
  { path: "/beta", name: "Birch" },
];
const navigation = { activeThreadId: "same", threads: [{ id: "same", title: "First chat" }] };
const actions = {
  onOpenProject: vi.fn(),
  onActivate: vi.fn(async () => true),
  onRevealMainChat: vi.fn(),
  onChoose: vi.fn(),
  onChooseForNewChat: vi.fn(async () => true),
  onRefresh: vi.fn(),
  onProjectsRefresh: vi.fn(),
};
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function render(
  extra: Partial<ComponentProps<typeof Sidebar>> = {},
  key = 0,
  organization = false,
) {
  return act(async () =>
    root.render(
      <>
        <Sidebar
          key={`sidebar:${key}`}
          rail
          desktop
          loading={false}
          workspace={projects[0]}
          projects={projects}
          navigation={navigation}
          busy={false}
          navigationError=""
          projectsError=""
          {...actions}
          {...extra}
        />
        {organization && (
          <ProjectOrganizationSettings
            key={`organization:${key}`}
            items={extra.projects ?? projects}
          />
        )}
      </>,
    ),
  );
}
function button(name: string, scope: ParentNode = container) {
  const match = [...scope.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name,
  );
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
}
const click = (b: HTMLButtonElement) => act(async () => b.click());
const pinned = () => container.querySelector(".sidebar-pinned-list")!;

test("project preview keeps its controls reachable and yields to the context menu", async () => {
  const getSidebarProjectInfo = vi.fn(async () => ({
    repository: "team/atlas",
    registeredChats: 0,
  }));
  vi.spyOn(platform, "getDesktopRpc").mockResolvedValue({
    request: { getSidebarProjectInfo },
  } as unknown as Awaited<ReturnType<typeof platform.getDesktopRpc>>);
  const onEditProject = vi.fn();
  await render({ projects: [{ ...projects[0]!, sourceDirectories: ["/data"] }], onEditProject });
  const title = button("Atlas");
  const row = title.closest(".sidebar-project-row")!;
  const preview = () => container.querySelector<HTMLElement>(".sidebar-project-preview");
  const pointer = (type: string, relatedTarget: EventTarget | null, pointerType = "mouse") =>
    act(async () => {
      row.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, relatedTarget }), { pointerType }),
      );
    });
  vi.useFakeTimers();
  try {
    await pointer("pointerover", null, "touch");
    await act(async () => vi.advanceTimersByTime(400));
    expect(preview()).toBeNull();
    await pointer("pointerover", null);
    expect(getSidebarProjectInfo).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(350));
    const card = preview()!;
    expect(card.textContent).toContain("1 个会话");
    expect(card.textContent).toContain("team/atlas");
    expect(card.textContent).toContain("/data");
    await pointer("pointerout", card);
    await click(button("置顶项目", card));
    expect(button("Atlas", pinned())).toBeTruthy();
    await click(button("编辑项目", card));
    expect(onEditProject).toHaveBeenCalledOnce();
    expect(preview()).toBeNull();
    await act(async () => title.focus());
    expect(preview()).toBeTruthy();
    await act(async () =>
      title.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    expect(preview()).toBeNull();
    expect(row.parentElement!.querySelector('[role="menu"]:not([hidden])')).toBeTruthy();
    expect(actions.onOpenProject).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("new chat reveals the main pane after successful navigation and confirms an apparently blank route", async () => {
  await render();
  await click(button("新聊天"));
  expect(actions.onActivate.mock.calls).toEqual([[null]]);
  await render({ navigation: { ...navigation, activeThreadId: null } });
  await click(button("新聊天"));
  expect(actions.onRevealMainChat).toHaveBeenCalledTimes(2);
  expect(actions.onActivate.mock.calls).toEqual([[null], [null]]);
  await render({ busy: true });
  expect(button("新聊天").disabled).toBe(true);
  await render({ workspace: null, navigation: null });
  await click(button("新聊天"));
  expect(actions.onChooseForNewChat).toHaveBeenCalledOnce();
  expect(actions.onChoose).not.toHaveBeenCalled();
  expect(actions.onRevealMainChat).toHaveBeenCalledTimes(3);
  await click(button("添加项目"));
  expect(actions.onChoose).toHaveBeenCalledOnce();
  expect(actions.onRevealMainChat).toHaveBeenCalledTimes(3);
  await render({ projectLocked: true });
  expect(button("添加项目").disabled).toBe(true);
  await click(button("添加项目"));
  expect(actions.onChoose).toHaveBeenCalledOnce();
});

test("pending, rejected, cancelled and locked new chat requests do not reveal the main pane", async () => {
  let finish!: (started: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  actions.onActivate.mockReturnValueOnce(pending);
  await render();
  await click(button("新聊天"));
  expect(actions.onRevealMainChat).not.toHaveBeenCalled();
  await act(async () => finish(false));
  expect(actions.onRevealMainChat).not.toHaveBeenCalled();
  await render({ workspace: null, navigation: null, onChooseForNewChat: async () => false });
  await click(button("新聊天"));
  expect(actions.onRevealMainChat).not.toHaveBeenCalled();
  await render({ busy: true });
  await click(button("新聊天"));
  expect(actions.onRevealMainChat).not.toHaveBeenCalled();
});

test("project and thread shortcuts persist after remount, route by project/id, and unpin without navigating", async () => {
  await render();
  await click(button("项目操作：Birch"));
  await click(button("置顶"));
  await click(button("更多会话操作：First chat"));
  await click(button("置顶会话", document.body));
  expect(pinned().querySelector("[aria-current]")?.textContent?.trim()).toBe("First chat");
  expect(container.querySelectorAll(".sidebar-item-link[aria-current]")).toHaveLength(1);
  expect(actions.onOpenProject).not.toHaveBeenCalled();
  // Both workspaces can use the same synthetic ID. Only the pinned owner is opened.
  await render(
    {
      workspace: projects[1],
      navigation: { activeThreadId: "same", threads: [{ id: "same", title: "Different chat" }] },
    },
    1,
  );
  await click(button("First chat", pinned()));
  await act(async () => {
    await vi.waitFor(() => expect(actions.onOpenProject).toHaveBeenCalledOnce());
  });
  await click(button("Birch", pinned()));
  expect(actions.onOpenProject.mock.calls).toEqual([
    ["/alpha", "same"],
    ["/beta", null],
  ]);
  await render({ busy: true }, 1);
  expect(button("First chat", pinned()).disabled).toBe(true);
  await click(button("取消置顶项目：Birch", pinned()));
  await click(button("更多会话操作：First chat", pinned()));
  await click(button("取消置顶", document.body));
  expect(pinned()).toBeNull();
  expect(document.activeElement).toBe(container.querySelector(".sidebar-section-toggle"));
  await render({}, 2);
  expect(pinned()).toBeNull();
  expect(actions.onOpenProject).toHaveBeenCalledTimes(2);
});

test("invalid preferences do not affect the project tree; a denied write keeps the bookmark in this window and reports the failure", async () => {
  localStorage.setItem(sidebarPinsKey, "not json");
  await render();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("unavailable");
  });
  await click(button("项目操作：Atlas"));
  await click(button("置顶"));
  expect(button("Atlas", pinned())).toBeTruthy();
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "无法保存置顶设置",
  );
  expect(actions.onOpenProject).not.toHaveBeenCalled();
});

test("project settings organize the live sidebar, preserve a focused assignment, and persist across remounts", async () => {
  await render({}, 0, true);
  function form(name: string, value: string) {
    const label = [
      ...container.querySelectorAll<HTMLLabelElement>(".settings-organization-name label"),
    ].find((label) => label.textContent?.trim() === name)!;
    const input = label.control as HTMLInputElement;
    input.focus();
    return (async () => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.form!.requestSubmit());
      return input;
    })();
  }
  function order() {
    return [...container.querySelector(".sidebar-workspace-list")!.children].map(
      (child) => child.getAttribute("aria-label") ?? child.textContent?.trim(),
    );
  }
  function assign(name: string, value: string) {
    const select = container.querySelector<HTMLSelectElement>(
      `select[aria-label="项目分组：${name}"]`,
    )!;
    select.focus();
    return act(async () => {
      select.value = [...select.options].find((option) => option.textContent === value)!.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  const atlas = container.querySelector('.sidebar-group[aria-label="Atlas"]');
  expect(order()).toEqual(["Atlas", "Birch"]);
  await form("新分组名称", "开发");
  await form("新分组名称", "归档");
  await assign("Atlas", "开发");
  expect(document.activeElement).toBe(
    container.querySelector('select[aria-label="项目分组：Atlas"]'),
  );
  await assign("Birch", "开发");
  button("上移项目：Birch").focus();
  await click(button("上移项目：Birch"));
  expect(document.activeElement).toBe(button("下移项目：Birch"));
  expect(order()).toEqual(["开发", "Birch", "Atlas"]);
  await assign("Atlas", "归档");
  button("上移分组：归档").focus();
  await click(button("上移分组：归档"));
  expect(document.activeElement).toBe(button("下移分组：归档"));
  expect(order()).toEqual(["归档", "Atlas", "开发", "Birch"]);
  const renamedInput = await form("分组名称：归档", "研究");
  expect(document.activeElement).toBe(renamedInput);
  expect(order()).toEqual(["研究", "Atlas", "开发", "Birch"]);
  expect(container.querySelector('.sidebar-group[aria-label="Atlas"]')).toBe(atlas);
  const saved = JSON.parse(localStorage.getItem(projectOrganizationKey)!);
  expect(saved.groups.map((group: { name: string }) => group.name)).toEqual(["研究", "开发"]);
  await render({}, 1, true);
  expect(order()).toEqual(["研究", "Atlas", "开发", "Birch"]);
  await click(button("删除分组：研究"));
  expect(container.textContent).toContain("不会删除登记或文件");
  await click(button("确认删除分组"));
  expect(order()).toEqual(["开发", "Birch", "未分组", "Atlas"]);
  expect(document.activeElement).toBe(container.querySelector(".settings-organization-name input"));
  expect(actions.onOpenProject).not.toHaveBeenCalled();
  expect(actions.onChoose).not.toHaveBeenCalled();
});

test("organization search filters by group, name or path without reordering or navigating", async () => {
  localStorage.setItem(
    projectOrganizationKey,
    JSON.stringify({
      groups: [{ id: "work", name: "研发" }],
      assignments: [["/alpha", "work"]],
      order: [],
    }),
  );
  await render({}, 0, true);
  const input = container.querySelector<HTMLInputElement>('input[aria-label="查找已登记项目"]')!;
  const results = () =>
    [...container.querySelectorAll(".settings-center-projects strong")].map(
      (item) => item.textContent,
    );
  async function search(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await search("研发");
  expect(results()).toEqual(["Atlas"]);
  await search(" /BeTa ");
  expect(results()).toEqual(["Birch"]);
  await search("atl");
  expect(results()).toEqual(["Atlas"]);
  await search("no result");
  expect(results()).toEqual([]);
  expect(container.textContent).toContain("未找到匹配的项目");
  await search("");
  expect(results()).toEqual(["Atlas", "Birch"]);
  expect(actions.onOpenProject).not.toHaveBeenCalled();
});

test("starts immediately, then keeps the latest sidebar destination while the host is switching", async () => {
  const catalog = {
    activeThreadId: "same",
    threads: [...navigation.threads, { id: "b", title: "Second" }, { id: "c", title: "Third" }],
  };
  await render({ navigation: catalog });
  await click(button("Third"));
  expect(actions.onActivate.mock.calls).toEqual([["c"]]);
  await render({ navigation: catalog, busy: true, threadSwitchPending: true });
  const target = button("Second");
  target.focus();
  expect(target.disabled).toBe(false);
  await click(button("First chat"));
  await click(target);
  expect(target.hasAttribute("data-opening")).toBe(true);
  expect(target.hasAttribute("aria-current")).toBe(false);
  expect(button("First chat").hasAttribute("data-opening")).toBe(false);
  expect(document.activeElement).toBe(target);
  expect(actions.onActivate).toHaveBeenCalledTimes(1);
  await render({ navigation: { ...catalog, activeThreadId: "c" } });
  expect(actions.onActivate.mock.calls).toEqual([["c"], ["b"]]);
  await render({ navigation: catalog, busy: true, threadSwitchPending: true });
  expect(button("Birch").disabled).toBe(false);
  await click(button("First chat"));
  await click(button("Birch"));
  expect(actions.onOpenProject).not.toHaveBeenCalled();
  await render({ navigation: catalog });
  expect(actions.onOpenProject.mock.calls).toEqual([["/beta", null]]);
  await render({ navigation: catalog, busy: true, threadSwitchPending: true });
  await click(button("Second"));
  await render({ navigation: catalog, busy: true });
  expect(target.disabled).toBe(true);
  expect(button("Birch").disabled).toBe(true);
  await render({ navigation: catalog });
  expect(actions.onActivate).toHaveBeenCalledTimes(2);
});
