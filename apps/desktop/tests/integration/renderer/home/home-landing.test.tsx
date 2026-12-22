// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { Home } from "@renderer/features/home/components/Home";
import type { Chat } from "@renderer/features/threads/components/Chat";

vi.mock("@renderer/features/threads/components/Chat", () => ({
  Chat: ({ projectHome, route, slashActions }: ComponentProps<typeof Chat>) => (
    <div
      data-project-home={projectHome}
      data-foreground={route?.foreground}
      data-commands={slashActions?.map(({ command }) => command).join(" ")}
    />
  ),
}));

type HomeProps = ComponentProps<typeof Home>;
const choose = vi.fn<HomeProps["choose"]>();
const refreshProjects = vi.fn<HomeProps["refreshProjects"]>();
const project = { name: "示例项目", path: "example" };
const noop = () => {};
const props: HomeProps = {
  desktop: true,
  workspace: null,
  loading: false,
  projectsLoaded: true,
  registeredProjectCount: 0,
  projects: [],
  projectsError: "",
  error: "",
  selecting: false,
  switching: false,
  busy: false,
  navigationLock: "",
  navigationError: "",
  projectNavigationLock: "",
  selectionVersion: 0,
  navigation: { activeThreadId: null, threads: [] },
  choose,
  refreshProjects,
  chooseForNewChat: async () => false,
  refresh: async () => {},
  setNavigationLock: noop,
  setProjectNavigationLock: noop,
  onOpenProject: noop,
  onActivate: async () => false,
  activate: async () => false,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = (extra: Partial<HomeProps> = {}) =>
  act(async () => root.render(<Home {...props} {...extra} />));
const main = () => container.querySelector("main")!;
const heading = () => main().querySelector("h1")?.textContent;
const button = () => main().querySelector(".home-select") as HTMLButtonElement | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  choose.mockReset().mockResolvedValue(false);
  refreshProjects.mockReset().mockResolvedValue(undefined);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

test("only a successful, empty registry and an explicitly empty window show first-project onboarding", async () => {
  await render({ workspace: undefined, loading: true, projectsLoaded: false });
  expect(main().textContent).toContain("正在读取当前项目");
  expect(button()).toBeNull();

  await render({ projectsLoaded: false });
  expect(main().textContent).toContain("正在读取项目列表");
  expect(button()).toBeNull();

  await render();
  expect(heading()).toBe("打开你的第一个项目");
  expect(button()?.textContent).toBe("打开文件夹");
  await act(async () => button()?.click());
  expect(choose).toHaveBeenCalledOnce();
  expect(refreshProjects).not.toHaveBeenCalled();

  await render({ busy: true, selecting: true });
  expect(button()?.disabled).toBe(true);
  expect(button()?.textContent).toBe("正在选择…");
  await act(async () => button()?.click());
  expect(choose).toHaveBeenCalledOnce();
});

test("registry errors override any previously successful empty list; retry is not the folder picker", async () => {
  const pending = Promise.withResolvers<void>();
  refreshProjects.mockReturnValue(pending.promise);
  await render({ projectsError: "项目记录不可读取" });
  expect(heading()).toBe("无法读取项目列表");
  expect(main().textContent).toContain("项目记录不可读取");
  await act(async () => button()?.click());
  expect(refreshProjects).toHaveBeenCalledOnce();
  expect(choose).not.toHaveBeenCalled();
  expect(button()?.disabled).toBe(true);
  expect(button()?.textContent).toBe("正在重试…");

  await act(async () => pending.resolve());
  await render();
  expect(heading()).toBe("打开你的第一个项目");
  expect(button()?.disabled).toBe(false);
});

test("workspace uncertainty, registered-but-unselected projects, and browser preview remain distinct", async () => {
  await render({ workspace: undefined, error: "项目状态不可读取" });
  expect(main().textContent).toContain("未能读取当前项目");
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe(
    "项目状态不可读取",
  );
  expect(button()?.textContent).toBe("打开文件夹");

  await render({ projects: [project], registeredProjectCount: 1 });
  expect(heading()).toBe("选择一个项目");
  expect(main().textContent).toContain("从侧边栏选择一个项目");

  await render({ desktop: false });
  expect(main().textContent).toContain("当前为网页预览");
  expect(button()).toBeNull();
});

test("registered but inaccessible folders are not a first-run state", async () => {
  await render({ registeredProjectCount: 2 });
  expect(heading()).toBe("已登记的项目暂不可用");
  const [open, retry] = main().querySelectorAll<HTMLButtonElement>(".home-select");
  expect(open?.textContent).toBe("打开文件夹");
  expect(retry?.textContent).toBe("重试读取项目列表");
  await act(async () => open?.click());
  expect(choose).toHaveBeenCalledOnce();
  expect(refreshProjects).not.toHaveBeenCalled();
  await act(async () => retry?.click());
  expect(refreshProjects).toHaveBeenCalledOnce();
});

test("a selected project without an active thread still mounts the workbench", async () => {
  await render({ workspace: project, projects: [project], registeredProjectCount: 1 });
  expect(heading()).toBe("示例项目");
  expect(main().querySelector('[data-project-home="true"]')).not.toBeNull();
  expect(button()).toBeNull();
});

test("thread commands join workbench commands only for the confirmed foreground thread", async () => {
  const workspace = project;
  const scoped = { workspace, onOpenUsage: () => {} };
  const commands = () =>
    main().querySelector<HTMLElement>('[data-foreground="true"]')?.dataset.commands?.split(" ") ??
    [];
  await render(scoped);
  expect(commands()).toContain("usage");
  expect(commands()).not.toContain("archive");
  const navigation = { activeThreadId: "one", threads: [{ id: "one", title: "First" }] };
  await render({ ...scoped, navigation });
  expect(commands()).toEqual(expect.arrayContaining(["usage", "side", "rename", "pin", "archive"]));
  expect(main().querySelector('[data-foreground="false"][data-commands]')).toBeNull();
  await render({
    ...scoped,
    workspace: { ...project, path: "local-chat:one", kind: "projectless" },
    navigation: { ...navigation },
  });
  expect(commands()).toContain("usage");
  expect(commands()).not.toContain("archive");
});
