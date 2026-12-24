// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { ProjectWorkbench } from "@renderer/features/home/components/ProjectWorkbench";
import { attachProjectTerminal } from "@renderer/features/terminal/components/projectTerminalSession";
import { ToolsDivider } from "@renderer/features/projectTools/components/ToolsDivider";
import {
  ProjectTools,
  type ProjectToolRequest,
} from "@renderer/features/projectTools/components/ProjectTools";
import { ProjectEnvironmentSettings } from "@renderer/features/settings/components/projects/ProjectEnvironmentSettings";
import { saveProjectWorkProfile } from "@renderer/features/settings/preferences/projectWorkProfile";
import { GitSettings } from "@renderer/features/settings/components/git/GitSettings";
import { getProjectFile, getProjectDirectory } from "@renderer/services/projectTools/files";
import {
  getGitWorktreeDiff,
  getGitWorktreeStatus,
} from "@renderer/services/projectTools/gitWorktree";
import { resetSideChat, sendSideChat } from "@renderer/services/conversations/sidechat";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
vi.mock("@renderer/services/platform/electrobun", async (load) => ({
  ...(await load<typeof import("@renderer/services/platform/electrobun")>()),
  getDesktopRpc: vi.fn(),
}));
vi.mock("@renderer/features/terminal/components/projectTerminalSession", () => ({
  attachProjectTerminal: vi.fn(),
}));
const terminalOwner = { dispose: vi.fn(), setVisible: vi.fn(), focus: vi.fn() };
vi.mock("@renderer/services/projectTools/files", () => ({
  getProjectFile: vi.fn(),
  getProjectDirectory: vi.fn(),
}));
vi.mock("@renderer/services/projectTools/gitWorktree", () => ({
  getGitWorktreeDiff: vi.fn(),
  getGitWorktreeStatus: vi.fn(),
}));
vi.mock("@renderer/services/conversations/sidechat", () => ({
  resetSideChat: vi.fn(),
  sendSideChat: vi.fn(),
}));
const onClose = vi.fn(),
  onToggleExpanded = vi.fn();
let el: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.resetAllMocks();
  const platform = await vi.importActual<typeof import("@renderer/services/platform/electrobun")>(
    "@renderer/services/platform/electrobun",
  );
  vi.mocked(getDesktopRpc).mockImplementation(platform.getDesktopRpc);
  localStorage.clear();
  vi.mocked(attachProjectTerminal).mockReturnValue(terminalOwner);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getProjectDirectory).mockImplementation(async (_path, dir) => ({
    relativePath: dir,
    truncated: false,
    entries: dir
      ? [{ kind: "file", name: "note", relativePath: "src/note" }]
      : [{ kind: "directory", name: "src", relativePath: "src" }],
  }));
  vi.mocked(getProjectFile).mockResolvedValue({ relativePath: "src/note", text: "kept preview" });
  vi.mocked(getGitWorktreeStatus).mockResolvedValue({
    isRepository: true,
    branch: "topic",
    truncated: false,
    entries: [{ group: "unstaged", status: "M", path: "edit" }],
  });
  vi.mocked(getGitWorktreeDiff).mockResolvedValue({ text: "kept diff", truncated: false });
  el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  el.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const render = (
  visible = true,
  path = "A",
  expanded = false,
  settings = false,
  request?: ProjectToolRequest,
) =>
  act(async () =>
    root.render(
      <>
        <ProjectTools
          workspace={{ name: path, path }}
          request={request}
          visible={visible}
          expanded={expanded}
          onClose={onClose}
          onToggleExpanded={onToggleExpanded}
        />
        {settings && <GitSettings />}
      </>,
    ),
  );
const find = <T extends HTMLElement = HTMLElement>(selector: string) => {
  const node = el.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
};
const click = (selector: string) => act(async () => find(selector).click());
const named = (name: string) => click(`button[aria-label="${name}"]`);
const picker = async (label: string) => {
  if (!el.querySelector(launcher)) await named("新建空白标签页");
  const card = [
    ...el.querySelectorAll<HTMLButtonElement>(
      '[data-tool-panel="blank"]:not([hidden]) .tools-cards button',
    ),
  ].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label);
  expect(card).toBeDefined();
  await act(async () => card!.click());
};
const tab = (tool: string) => `[role="tab"][data-tool="${tool}"]`;
const panel = (tool: string) => `[data-tool-panel="${tool}"]`;
const key = (key: string) =>
  act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
const edit = (text: string) =>
  act(async () => {
    const input = find<HTMLTextAreaElement>("textarea");
    editTextarea(input, text);
  });
const launcher = `${panel("blank")}:not([hidden])`;
const enterSearch = (field: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("blank launchers own their input and forward the bounded file search result to preview", async () => {
  const query = Promise.withResolvers<{ matches: { path: string }[] }>();
  const searchProjectIndex = vi.fn().mockReturnValue(query.promise);
  vi.mocked(getDesktopRpc).mockResolvedValue({
    request: { searchProjectIndex },
  } as unknown as Awaited<ReturnType<typeof getDesktopRpc>>);
  await render();
  const firstTab = find(tab("blank"));
  const firstInput = find<HTMLInputElement>(`${launcher} input`);
  await enterSearch(firstInput, "note");
  await click(`${launcher} button[type="submit"]`);
  expect(searchProjectIndex).toHaveBeenCalledExactlyOnceWith(
    { workspacePath: "A", query: "note", contents: false, cursor: undefined },
    { maxRequestTime: 300000 },
  );
  await act(async () => query.resolve({ matches: [{ path: "src/note" }] }));
  await named("新建空白标签页");
  const secondInput = find<HTMLInputElement>(`${launcher} input`);
  expect(secondInput.value).toBe("");
  expect(el.querySelector(`${launcher} [aria-label="建议"]`)).toBeNull();
  await enterSearch(secondInput, "javascript:alert(1)");
  await click(`${launcher} button[type="submit"]`);
  expect(find(`${launcher} [role="status"]`).textContent).toContain("HTTPS");
  expect(searchProjectIndex).toHaveBeenCalledTimes(1);
  await act(async () => firstTab.click());
  expect(firstInput.value).toBe("note");
  await click(`${launcher} button[title="src/note"]`);
  expect(find(tab("file")).getAttribute("aria-selected")).toBe("true");
  expect(getProjectFile).toHaveBeenCalledExactlyOnceWith("A", "src/note");
  await named("新建空白标签页");
  expect(find(`${launcher} [aria-label="建议"] button`).title).toBe("src/note");
  await render(true, "B");
  expect(el.querySelector('[aria-label="建议"]')).toBeNull();
});

test("projectless launchers offer the browser input without routing project tools or file searches", async () => {
  await act(async () =>
    root.render(
      <ProjectTools
        workspace={{ name: "Scratch", path: "Scratch", kind: "projectless" }}
        visible
        onClose={onClose}
        request={{ tool: "files", path: "note" }}
      />,
    ),
  );
  const input = find<HTMLInputElement>(`${launcher} input`);
  expect(input.getAttribute("aria-label")).toBe("输入网址");
  expect(el.querySelector(".tools-cards")).toBeNull();
  await enterSearch(input, "note");
  await click(`${launcher} button[type="submit"]`);
  expect(find(`${launcher} [role="status"]`).textContent).toContain("HTTPS");
  expect(getDesktopRpc).not.toHaveBeenCalled();
  expect(getProjectFile).not.toHaveBeenCalled();
});

test("a URL replaces its blank tab, retains its native session when hidden and releases it on close", async () => {
  const browserTab = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getDesktopRpc).mockResolvedValue({ request: { browserTab } } as unknown as Awaited<
    ReturnType<typeof getDesktopRpc>
  >);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  await render();
  expect(document.activeElement).toBe(find(`${launcher} input`));
  await enterSearch(find<HTMLInputElement>(`${launcher} input`), "localhost:3000/demo");
  await click(`${launcher} button[type="submit"]`);
  expect(el.querySelector(tab("blank"))).toBeNull();
  expect(find(tab("browser")).textContent).toContain("localhost:3000");
  const [{ key }] = browserTab.mock.calls[0];
  expect(browserTab.mock.calls[0][0]).toEqual({
    key,
    action: "open",
    url: "http://localhost:3000/demo",
    remember: false,
  });
  expect(find<HTMLButtonElement>('button[aria-label="后退"]').disabled).toBe(true);
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent("codexbun-browser-state", {
        detail: { key, url: "https://example.org/next", back: true, forward: false },
      }),
    );
  });
  expect(find(tab("browser")).textContent).toContain("example.org");
  const sideKey = async (button: number) =>
    act(async () => {
      find(".browser-toolbar").dispatchEvent(
        new MouseEvent("mouseup", { button, bubbles: true, cancelable: true }),
      );
    });
  await sideKey(4);
  expect(browserTab.mock.calls.map(([cmd]) => cmd.action)).not.toContain("forward");
  await sideKey(3);
  expect(browserTab).toHaveBeenLastCalledWith({ key, action: "back" });
  await named("后退");
  expect(browserTab).toHaveBeenCalledWith({ key, action: "back" });
  await named("新建空白标签页");
  expect(find(panel("browser")).hidden).toBe(true);
  await click(tab("browser"));
  await named("刷新");
  expect(browserTab).toHaveBeenCalledWith({ key, action: "reload" });
  expect(browserTab.mock.calls.filter(([cmd]) => cmd.action === "open")).toHaveLength(1);
  await named("关闭example.org标签");
  expect(browserTab).toHaveBeenCalledWith({ key, action: "close" });
});

test("browser tab actions target the clicked tab and duplicate the latest same-site address", async () => {
  const browserTab = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getDesktopRpc).mockResolvedValue({ request: { browserTab } } as unknown as Awaited<
    ReturnType<typeof getDesktopRpc>
  >);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  await render();
  async function open(url: string) {
    if (!el.querySelector(launcher)) await named("新建空白标签页");
    await enterSearch(find<HTMLInputElement>(`${launcher} input`), url);
    await click(`${launcher} button[type="submit"]`);
    return el.querySelectorAll<HTMLButtonElement>(tab("browser"));
  }
  const [first, second] = await (async () => {
    await open("https://example.org/one");
    return open("http://localhost:3000/two");
  })();
  const usedKey = browserTab.mock.calls.filter(([cmd]) => cmd.action === "open")[0][0].key;
  const latest = "https://example.org/same-site#anchor";
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent("codexbun-browser-state", {
        detail: { key: usedKey, url: latest, back: true, forward: false },
      }),
    );
  });
  async function context(target = first) {
    await act(async () =>
      target.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: 160,
          clientY: 24,
        }),
      ),
    );
  }
  async function choose(label: string) {
    const button = document.querySelector<HTMLButtonElement>(
      `[role="menuitem"][aria-label="${label}"]`,
    );
    expect(button).not.toBeNull();
    await act(async () => button!.click());
  }
  await context();
  await choose("重新加载");
  expect(browserTab).toHaveBeenCalledWith({ key: usedKey, action: "reload" });
  expect(second.getAttribute("aria-selected")).toBe("true");
  await context();
  await choose("复制网址");
  expect(copy).toHaveBeenCalledWith(latest);
  expect(el.querySelector(".browser-tab-feedback")).toBeNull();
  expect(el.querySelector(".chat-sr-only[role=status]")?.textContent).toBe("已复制网址。");
  copy.mockRejectedValueOnce(new Error("clipboard unavailable"));
  await context();
  await choose("复制网址");
  expect(document.querySelector(".app-notification [role=alert]")?.textContent).toBe(
    "无法复制网址。",
  );
  await context();
  await choose("在默认浏览器中打开");
  expect(browserTab).toHaveBeenCalledWith({ key: usedKey, action: "external" });
  await act(async () =>
    first.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
    ),
  );
  expect(document.activeElement?.getAttribute("aria-label")).toBe("在右侧新建标签页");
  await key("Escape");
  expect(document.activeElement).toBe(first);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await context();
  await choose("复制标签页");
  const opened = browserTab.mock.calls.filter(([cmd]) => cmd.action === "open").map(([cmd]) => cmd);
  expect(opened.map((cmd) => cmd.url)).toEqual([
    "https://example.org/one",
    "http://localhost:3000/two",
    latest,
  ]);
  expect(opened[2].key).not.toBe(usedKey);
  const tabs = el.querySelectorAll(tab("browser"));
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  expect(tabs[2]).toBe(second);
});

test("the file tree reads changed paths only on expansion and keeps them across tab switches", async () => {
  await render();
  await picker("文件");
  expect(find(".file-empty").textContent).toContain("打开文件");
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await click(".file-group");
  const entry = find(".file-changes .project-file-row");
  expect(entry.textContent).toBe("edit");
  await picker("侧边聊天");
  await click(tab("files"));
  expect(find(".file-changes .project-file-row")).toBe(entry);
  expect(getGitWorktreeStatus).toHaveBeenCalledTimes(1);
  expect(getProjectDirectory).toHaveBeenCalledTimes(1);
});

test("lazy tabs keep expanded folders, file previews and chosen diffs through switching and hiding, until closed", async () => {
  await render();
  expect(getProjectDirectory).not.toHaveBeenCalled();
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await picker("文件");
  const folder = find<HTMLDetailsElement>(".project-files-list details");
  await act(async () => {
    const toggled = new Promise<void>((r) =>
      folder.addEventListener("toggle", () => r(), { once: true }),
    );
    find(".project-files-list summary").click();
    await toggled;
  });
  await click('button[title="src/note"]');
  const file = find(`${panel("files")} pre`);
  await picker("更改");
  await click("button.git-worktree-row");
  const diff = find(`${panel("changes")} .git-worktree-detail pre`);
  await render(false);
  await render();
  await picker("文件");
  expect(el.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(folder.open).toBe(true);
  expect(find(`${panel("files")} pre`)).toBe(file);
  expect(find(panel("files")).hidden).toBe(false);
  await click(tab("changes"));
  expect(find(`${panel("changes")} .git-worktree-detail pre`)).toBe(diff);
  expect(find(panel("changes")).hidden).toBe(false);
  expect(getGitWorktreeStatus).toHaveBeenCalledTimes(1);
  expect(getGitWorktreeDiff).toHaveBeenCalledTimes(1);
  expect(getProjectDirectory).toHaveBeenCalledTimes(2);
  expect(getProjectFile).toHaveBeenCalledTimes(1);
  await named("关闭文件标签");
  expect(el.querySelector(panel("files"))).toBeNull();
  expect(document.activeElement).toBe(find(tab("changes")));
});

test("roving focus wraps, Home/End select, and a new blank immediately focuses its launcher", async () => {
  await render();
  await picker("文件");
  await picker("侧边聊天");
  await picker("更改");
  await key("Home");
  expect(document.activeElement).toBe(find(tab("files")));
  await key("ArrowLeft");
  expect(document.activeElement).toBe(find(tab("changes")));
  await key("ArrowRight");
  await key("ArrowRight");
  expect(document.activeElement).toBe(find(tab("sidechat")));
  await key("Delete");
  expect(document.activeElement).toBe(find(tab("changes")));
  await key("Home");
  await key("End");
  expect(find(tab("changes")).getAttribute("aria-selected")).toBe("true");
  await named("新建空白标签页");
  const blank = find('[data-tool="blank"][aria-selected="true"]');
  expect(find(panel("blank")).textContent).toContain("打开");
  expect(document.activeElement).toBe(find('input[type="search"]'));
  await named("新建空白标签页");
  expect(el.querySelectorAll(tab("blank"))).toHaveLength(2);
  expect(document.activeElement).toBe(find(`${panel("blank")}:not([hidden]) input`));
  await key("Escape");
  expect(document.activeElement).toBe(blank);
  await key("Escape");
  expect(find(tab("changes")).getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(find(tab("changes")));
  expect(onClose).not.toHaveBeenCalled();
  await named("关闭更改标签");
  expect(document.activeElement).toBe(find(tab("files")));
  await key("Delete");
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(el.querySelector('[role="tab"]')).toBeNull();
  await render(false);
  await render();
  expect(el.querySelectorAll(tab("blank"))).toHaveLength(1);
  expect(document.activeElement).toBe(find(`${launcher} input`));
  await named("进入完整视图");
  await render(true, "A", true);
  await named("退出完整视图");
  expect(onToggleExpanded).toHaveBeenCalledTimes(2);
  await named("关闭右侧栏");
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("side-chat tabs isolate drafts, preserve mounted replies while hidden, and release UI on close", async () => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  const reply = Promise.withResolvers<{ text: string }>();
  vi.mocked(sendSideChat).mockReturnValue(reply.promise);
  await render();
  await picker("侧边聊天");
  const firstTab = find(tab("sidechat"));
  const firstPanel = find(panel("sidechat"));
  await edit("question");
  await picker("侧边聊天");
  const secondTab = find(`${tab("sidechat")}[aria-selected="true"]`);
  expect(firstPanel.hidden).toBe(true);
  expect(secondTab.id).not.toBe(firstTab.id);
  expect(find<HTMLTextAreaElement>(`${panel("sidechat")}:not([hidden]) textarea`).value).toBe("");
  await act(async () => firstTab.click());
  expect(find<HTMLTextAreaElement>(`${panel("sidechat")}:not([hidden]) textarea`).value).toBe(
    "question",
  );
  await click(`${panel("sidechat")}:not([hidden]) button[type="submit"]`);
  await act(async () => secondTab.click());
  await act(async () => {
    firstTab.dispatchEvent(
      new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }),
    );
  });
  expect(firstTab.isConnected).toBe(true);
  await render(false);
  await act(async () => reply.resolve({ text: "background answer" }));
  await render();
  await act(async () => firstTab.click());
  expect(firstPanel.querySelector('[role="log"]')?.textContent).toContain("background answer");
  await named("关闭侧边聊天标签");
  expect(firstPanel.isConnected).toBe(false);
  expect(secondTab.isConnected).toBe(true);
  expect(sendSideChat).toHaveBeenCalledTimes(1);
  expect(resetSideChat).toHaveBeenCalledExactlyOnceWith(
    "A",
    vi.mocked(sendSideChat).mock.calls[0]?.[0].conversationId,
    true,
  );
  await edit("private");
  await render(true, "B");
  expect(el.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(find(tab("blank")).getAttribute("aria-selected")).toBe("true");
  await picker("侧边聊天");
  expect(find<HTMLTextAreaElement>("textarea").value).toBe("");
  expect(find('[role="log"]').textContent).toBe("");
});

test("Git preload warms the hidden project pane and refresh replaces its speculative result", async () => {
  await render(false, "A", false, true);
  const switches = [...el.querySelectorAll<HTMLInputElement>("[role=switch]")];
  const preload = switches.find(
    (input) =>
      document.getElementById(input.getAttribute("aria-labelledby")!)?.textContent ===
      "预载 Git 差异",
  )!;
  expect(preload.checked).toBe(false);
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  expect(getGitWorktreeDiff).not.toHaveBeenCalled();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => preload.click());
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(getGitWorktreeStatus).toHaveBeenCalledExactlyOnceWith("A");
  expect(getGitWorktreeDiff).toHaveBeenCalledExactlyOnceWith(
    "A",
    { group: "unstaged", path: "edit" },
    false,
  );
  expect(el.querySelector('[role="tab"]')).toBeNull();
  expect(find(panel("changes")).hidden).toBe(true);
  await render(true, "A", false, true);
  await picker("更改");
  await click("button.git-worktree-row");
  expect(find(`${panel("changes")} .git-worktree-detail pre`).textContent).toContain("kept diff");
  expect(getGitWorktreeDiff).toHaveBeenCalledTimes(1);
  vi.mocked(getGitWorktreeDiff).mockResolvedValue({ text: "fresh diff", truncated: false });
  await named("刷新 Git 状态");
  expect(find(`${panel("changes")} .git-worktree-detail pre`).textContent).not.toContain(
    "kept diff",
  );
  expect(find(`${panel("changes")} .git-worktree-detail pre`).textContent).toContain("fresh diff");
  expect(getGitWorktreeDiff).toHaveBeenCalledTimes(2);
  await render(false, "B", false, true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(getGitWorktreeStatus).toHaveBeenLastCalledWith("B");
  expect(getGitWorktreeDiff).toHaveBeenLastCalledWith(
    "B",
    { group: "unstaged", path: "edit" },
    false,
  );
});

const workspaces = [
  { name: "Demo", path: "A" },
  { name: "Demo", path: "B" },
  { name: "临时", path: "none", kind: "projectless" as const },
];
async function workEnvironment(visible = false, path = "A", preview = false) {
  await act(async () =>
    root.render(
      <>
        <ProjectEnvironmentSettings items={workspaces} />
        <ProjectTools
          workspace={{ name: path, path }}

          visible={visible}
          onClose={onClose}
          request={preview ? { tool: "files", path: "src/note" } : undefined}
        />
      </>,
    ),
  );
}
const field = (label: string) =>
  [...el.querySelectorAll("select")].find(
    (s) => document.getElementById(s.getAttribute("aria-labelledby")!)?.textContent === label,
  )!;
async function chooseField(label: string, value: string) {
  await act(async () => {
    const s = field(label);
    s.value = value;
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function pressName(label: string) {
  await act(async () =>
    [...el.querySelectorAll("button")]
      .find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label)!
      .click(),
  );
}

test("editing a registered project's environment neither navigates nor reads files; its saved choices reach only that project's tools", async () => {
  await workEnvironment();
  expect(field("配置项目").options).toHaveLength(2);
  await chooseField("配置项目", "B");
  await chooseField("首次打开项目工具", "files");
  await chooseField("项目 Git 预载", "on");
  await pressName("保存项目偏好");
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await workEnvironment(true);
  expect(el.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(find(tab("blank")).getAttribute("aria-selected")).toBe("true");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await workEnvironment(false, "B");
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(getGitWorktreeStatus).toHaveBeenCalledExactlyOnceWith("B");
  expect(getGitWorktreeDiff).toHaveBeenCalledExactlyOnceWith(
    "B",
    { group: "unstaged", path: "edit" },
    false,
  );
  expect(getProjectDirectory).not.toHaveBeenCalled();
  await workEnvironment(true, "B");
  expect(find(tab("files")).getAttribute("aria-selected")).toBe("true");
  expect(getProjectDirectory).toHaveBeenCalledExactlyOnceWith("B", "", 0, false);
});
test("denied save rolls back runtime, cancel restores saved controls; reset removes the override", async () => {
  await workEnvironment();
  await chooseField("项目 Git 预载", "on");
  const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("quota");
  });
  try {
    await pressName("保存项目偏好");
    expect(document.querySelector(".app-notifications")?.textContent).toContain("未能保存");
    expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  } finally {
    fail.mockRestore();
  }
  await pressName("取消修改");
  expect(field("项目 Git 预载").value).toBe("inherit");
  await chooseField("首次打开项目工具", "files");
  await pressName("保存项目偏好");
  await pressName("恢复默认值");
  await pressName("保存项目偏好");
  expect(localStorage.length).toBe(0);
});
test("changing project discards the editor draft, conflicting writes do not overwrite the other choice, explicit preview wins", async () => {
  await workEnvironment();
  await chooseField("首次打开项目工具", "files");
  await chooseField("配置项目", "B");
  await chooseField("配置项目", "A");
  expect(field("首次打开项目工具").value).toBe("picker");
  await chooseField("首次打开项目工具", "files");
  await act(async () => {
    expect(saveProjectWorkProfile("A", "picker:inherit", "changes:off")).toBe("saved");
  });
  expect(el.textContent).toContain("请重新载入");
  expect(saveProjectWorkProfile("A", "picker:inherit", "picker:on")).toBe("stale");
  await pressName("重新载入");
  expect(field("首次打开项目工具").value).toBe("changes");
  await workEnvironment(true, "A", true);
  expect(find(tab("file")).getAttribute("aria-selected")).toBe("true");
  expect(getProjectFile).toHaveBeenCalledExactlyOnceWith("A", "src/note");
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
});

test("on-demand project suppresses enabled global warmup; resetting to inherit restores it without opening the pane", async () => {
  localStorage.setItem("codexBun.git.preloadDiffs", "on");
  expect(saveProjectWorkProfile("A", "picker:inherit", "picker:off")).toBe("saved");
  await workEnvironment(false);
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await pressName("恢复默认值");
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await pressName("保存项目偏好");
  expect(getGitWorktreeStatus).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(getGitWorktreeStatus).toHaveBeenCalledExactlyOnceWith("A");
  expect(el.querySelector("[role=tab]")).toBeNull();
});

test("keyboard resizes within the workspace, saves the chosen width and can reset it", async () => {
  await act(async () =>
    root.render(
      <>
        <ToolsDivider />
        <aside />
      </>,
    ),
  );
  const divider = find('[role="separator"]');
  Object.defineProperty(el, "clientWidth", { value: 1200 });
  Object.defineProperty(divider, "offsetWidth", { value: 10 });
  divider.focus();
  await key("End");
  expect(divider.getAttribute("aria-valuenow")).toBe("890");
  await key("ArrowRight");
  expect(localStorage.getItem("codexBun.tools.widthPx")).toBe("874");
  await key("Home");
  await key("ArrowRight");
  expect(el.style.getPropertyValue("--tools-width")).toBe("260px");
  await act(async () => divider.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(el.style.getPropertyValue("--tools-width")).toBe("");
  expect(localStorage.getItem("codexBun.tools.widthPx")).toBeNull();
});

test.each(["侧边聊天", "文件"])(
  "widening %s to the split limit opens full view and restores the tab and split width",
  async (name) => {
    localStorage.setItem("codexBun.tools.widthPx", "400");
    await render();
    await picker(name);
    const selected = find('[role="tab"][aria-selected="true"]');
    if (name === "侧边聊天") await edit("keep this draft");
    const divider = find('[role="separator"]');
    Object.defineProperty(el, "clientWidth", { value: 1200 });
    Object.defineProperty(divider, "offsetWidth", { value: 10 });
    vi.spyOn(find("aside"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 600));
    divider.setPointerCapture = vi.fn();
    const pointer = (type: string, x: number) =>
      act(async () => {
        divider.dispatchEvent(
          Object.assign(new MouseEvent(type, { clientX: x, bubbles: true }), {
            pointerId: 1,
            isPrimary: true,
          }),
        );
      });
    await pointer("pointerdown", 800);
    await pointer("pointermove", 311);
    expect(el.style.getPropertyValue("--tools-width")).toBe("889px");
    expect(onToggleExpanded).not.toHaveBeenCalled();
    await pointer("pointercancel", 311);
    expect(el.style.getPropertyValue("--tools-width")).toBe("400px");
    await pointer("pointerdown", 800);
    await pointer("pointermove", 600);
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    await pointer("pointermove", 310);
    expect(onToggleExpanded).not.toHaveBeenCalled();
    expect(el.style.getPropertyValue("--tools-width")).toBe("400px");
    expect(localStorage.getItem("codexBun.tools.widthPx")).toBe("400");
    await pointer("pointerdown", 800);
    await pointer("pointermove", 310);
    expect(onToggleExpanded).toHaveBeenCalledOnce();
    await render(true, "A", true);
    expect(el.querySelector('[role="separator"]')).toBeNull();
    expect(document.activeElement).toBe(find('button[aria-label="退出完整视图"]'));
    await named("退出完整视图");
    await render();
    expect(find('[role="tab"][aria-selected="true"]')).toBe(selected);
    if (name === "侧边聊天")
      expect(find<HTMLTextAreaElement>("textarea").value).toBe("keep this draft");
    expect(el.style.getPropertyValue("--tools-width")).toBe("400px");
    expect(onToggleExpanded).toHaveBeenCalledTimes(2);
    find('[role="separator"]').focus();
    await key("End");
    expect(onToggleExpanded).toHaveBeenCalledTimes(3);
  },
);

test("terminal opens from the picker and keeps its owner through tab and pane changes", async () => {
  await render();
  expect(attachProjectTerminal).not.toHaveBeenCalled();
  await picker("终端");
  const terminal = find(tab("terminal"));
  expect(terminal.getAttribute("aria-selected")).toBe("true");
  expect(terminal.title).toBe("A");
  expect(terminal.textContent).toBe("A");
  expect(attachProjectTerminal).toHaveBeenCalledTimes(1);
  expect(vi.mocked(attachProjectTerminal).mock.calls[0]?.[1]).toBe("A");

  await picker("文件");
  expect(find(panel("terminal")).hidden).toBe(true);
  expect(terminalOwner.setVisible).toHaveBeenLastCalledWith(false);
  await key("ArrowLeft");
  expect(document.activeElement).toBe(terminal);
  expect(terminalOwner.setVisible).toHaveBeenLastCalledWith(true);
  await render(false);
  expect(terminalOwner.setVisible).toHaveBeenLastCalledWith(false);
  await render();
  expect(terminalOwner.setVisible).toHaveBeenLastCalledWith(true);
  expect(attachProjectTerminal).toHaveBeenCalledTimes(1);
  expect(terminalOwner.dispose).not.toHaveBeenCalled();

  await key("Delete");
  expect(el.querySelector(panel("terminal"))).toBeNull();
  expect(terminalOwner.dispose).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(find(tab("files")));
});

test("terminal tab shows the selected starting directory until the tab closes", async () => {
  vi.mocked(attachProjectTerminal).mockImplementation((_viewport, _path, update, options) => {
    update({ kind: "running", truncated: false });
    options.updatePromptBottom(30);
    return terminalOwner;
  });
  await act(async () =>
    root.render(
      <ProjectTools
        workspace={{
          name: "Project",
          path: "D:/project",
          sourceDirectories: ["D:/second", "D:/third"],
        }}
        visible
        onClose={onClose}
      />,
    ),
  );
  const terminal = () => find<HTMLButtonElement>(tab("terminal"));
  await picker("终端");
  expect(terminal().title).toBe("D:/project");
  await click('button[aria-keyshortcuts="Alt+2"]');
  expect(terminal().textContent).toBe("D:/second");
  expect(terminal().title).toBe("D:/second");
  expect(vi.mocked(attachProjectTerminal).mock.lastCall?.[3].sourceDirectory).toBe("D:/second");
  await picker("文件");
  expect(terminal().title).toBe("D:/second");
  await named("关闭终端标签");
  await picker("终端");
  expect(terminal().title).toBe("D:/project");
  expect(vi.mocked(attachProjectTerminal).mock.lastCall?.[3].sourceDirectory).toBeUndefined();
  await act(async () => {
    find(".project-terminal").dispatchEvent(
      new KeyboardEvent("keydown", { altKey: true, key: "3", bubbles: true, cancelable: true }),
    );
  });
  expect(terminal().title).toBe("D:/third");
  expect(vi.mocked(attachProjectTerminal).mock.lastCall?.[3].sourceDirectory).toBe("D:/third");
});

test("Git handoff opens the terminal tab and preserves the existing Git panel", async () => {
  await render();
  await picker("更改");
  const changes = find(tab("changes"));
  find<HTMLDetailsElement>(".git-push-guide").open = true;
  await click(".git-push-guide button");
  expect(find(tab("terminal")).getAttribute("aria-selected")).toBe("true");
  expect(find(tab("changes"))).toBe(changes);
  await click(tab("changes"));
  expect(find<HTMLDetailsElement>(".git-push-guide").open).toBe(true);
});

test("Git Changes opens in the side pane and can be expanded without losing the chat", async () => {
  await act(async () =>
    root.render(
      <ProjectWorkbench
        workspace={{ name: "Project", path: "A" }}
        threadActions={null}
        notice={null}
        navigationLock=""
        projectSelectionPending={false}
        onProjectNavigationLock={() => {}}
        busy={false}
        selectionVersion={0}
        activeThreadId={null}
        onActivate={vi.fn()}
      >
        {() => <textarea defaultValue="draft" />}
      </ProjectWorkbench>,
    ),
  );
  const full = () => find(".project-surfaces").dataset.toolsExpanded;
  const opener = find('button[aria-label="查看 Git 更改"]');
  const draft = find<HTMLTextAreaElement>("textarea");
  await act(async () => opener.click());
  expect(full()).toBe("false");
  expect(document.activeElement).toBe(find(tab("changes")));
  await click(".git-worktree-row");
  expect(find(".git-worktree-detail").textContent).toContain("kept diff");
  await named("进入完整视图");
  expect(full()).toBe("true");
  await named("退出完整视图");
  expect(full()).toBe("false");
  await named("进入完整视图");
  await named("返回聊天");
  expect(document.activeElement).toBe(opener);
  expect(find("textarea")).toBe(draft);
  expect(draft.value).toBe("draft");
  await named("显示标签页");
  expect(full()).toBe("false");
  await picker("侧边聊天");
  expect(full()).toBe("false");
  await click(tab("changes"));
  expect(full()).toBe("false");
  expect(find(".git-worktree-detail").textContent).toContain("kept diff");
});

test("the workbench closes an empty side pane and restores the opener before reopening a blank tab", async () => {
  await act(async () =>
    root.render(
      <ProjectWorkbench
        workspace={{ name: "Project", path: "A" }}
        threadActions={null}
        notice={null}
        navigationLock=""
        projectSelectionPending={false}
        onProjectNavigationLock={() => {}}
        busy={false}
        selectionVersion={0}
        activeThreadId={null}
        onActivate={vi.fn()}
      >
        {() => <textarea />}
      </ProjectWorkbench>,
    ),
  );
  await named("显示标签页");
  expect(el.querySelectorAll(tab("blank"))).toHaveLength(1);
  expect(document.activeElement).toBe(find(`${launcher} input`));
  await named("关闭空白标签页");
  expect(find<HTMLElement>("#project-tools-panel").hidden).toBe(true);
  expect(document.activeElement).toBe(find('button[aria-label="显示标签页"]'));
  await named("显示标签页");
  expect(el.querySelectorAll(tab("blank"))).toHaveLength(1);
  expect(document.activeElement).toBe(find(`${launcher} input`));
});

test("new chats open in split view unless launching a specific tool with full view enabled", async () => {
  localStorage.setItem("codexBun.tools.defaultFullView", "on");
  const show = (route: number, threadId: string | null) =>
    act(async () =>
      root.render(
        <ProjectWorkbench
          workspace={{ name: "Project", path: "A" }}
          threadActions={null}
          notice={null}
          navigationLock=""
          projectSelectionPending={false}
          onProjectNavigationLock={() => {}}
          busy={false}
          selectionVersion={0}
          contentLayoutRoute={route}
          activeThreadId={threadId}
          onActivate={vi.fn()}
        >
          {() => null}
        </ProjectWorkbench>,
      ),
    );
  const expanded = () => find(".project-surfaces").dataset.toolsExpanded;
  await show(1, null);
  expect(expanded()).toBe("false");
  await named("显示标签页");
  expect(expanded()).toBe("false");
  await named("进入完整视图");
  expect(expanded()).toBe("true");
  await named("退出完整视图");
  await show(1, "first-send");
  expect(expanded()).toBe("false");
  await named("关闭右侧栏");
  await named("显示标签页");
  expect(expanded()).toBe("false");
  await show(2, "older-thread");
  expect(expanded()).toBe("false");
  await show(3, null);
  expect(expanded()).toBe("false");
  await named("关闭右侧栏");
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "Backquote", ctrlKey: true, cancelable: true }),
    );
  });
  expect(expanded()).toBe("true");
  localStorage.setItem("codexBun.tools.defaultFullView", "off");
  await show(3, "next-first-send");
  expect(expanded()).toBe("true");
  await show(4, null);
  expect(expanded()).toBe("false");
});

test("worktree preparation and Ctrl+Backquote reveal the same terminal from the workbench", async () => {
  await act(async () =>
    root.render(
      <ProjectWorkbench
        workspace={{ name: "Worktree", path: "B" }}
        threadActions={null}
        notice={null}
        preparation={{ status: "missing" }}
        navigationLock=""
        projectSelectionPending={false}
        onProjectNavigationLock={() => {}}
        busy={false}
        selectionVersion={0}
        activeThreadId={null}
        onActivate={vi.fn()}
      >
        {() => null}
      </ProjectWorkbench>,
    ),
  );
  expect(el.querySelector('.project-bar-actions [data-hover-key="Ctrl+`"]')).toBeNull();
  find<HTMLDetailsElement>(".local-preparation details").open = true;
  await click(".local-preparation button");
  expect(find(tab("terminal")).getAttribute("aria-selected")).toBe("true");
  expect(vi.mocked(attachProjectTerminal).mock.calls[0]?.[1]).toBe("B");
  await named("关闭右侧栏");
  expect(terminalOwner.setVisible).toHaveBeenLastCalledWith(false);
  await act(async () => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "Backquote", ctrlKey: true, cancelable: true }),
    );
  });
  expect(find(tab("terminal")).getAttribute("aria-selected")).toBe("true");
  expect(terminalOwner.setVisible).toHaveBeenLastCalledWith(true);
  expect(attachProjectTerminal).toHaveBeenCalledTimes(1);
});

test("a selection opens a focused fresh side draft without overwriting the current tab or sending", async () => {
  await render(true, "A", false, false, { tool: "sidechat", parentThreadId: "parent" });
  const first = find<HTMLTextAreaElement>(`${panel("sidechat")} textarea`);
  await edit("existing");
  const request = { tool: "sidechat", parentThreadId: "parent", quote: "> selection\n\n" } as const;
  const show = () => render(true, "A", false, false, request);
  await show();
  const next = find<HTMLTextAreaElement>(`${panel("sidechat")}:not([hidden]) textarea`);
  expect(next.value).toBe(request.quote);
  expect(document.activeElement).toBe(next);
  expect(first.isConnected).toBe(true);
  expect(first.value).toBe("existing");
  await act(async () => editTextarea(next, "changed"));
  await show();
  expect(next.value).toBe("changed");
  expect(el.querySelectorAll(tab("sidechat"))).toHaveLength(2);
  expect(sendSideChat).not.toHaveBeenCalled();
});

test("context and middle clicks target the pointed tab, preserving side drafts and active selection", async () => {
  await render();
  await picker("侧边聊天");
  await edit("retain this");
  const side = find(tab("sidechat"));
  const middle = (el: Element) =>
    act(async () => {
      el.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    });
  const right = (el: Element) =>
    act(async () => {
      el.dispatchEvent(
        new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
      );
    });
  await middle(side);
  expect(side.isConnected).toBe(true);
  await right(side);
  expect(
    document
      .querySelector('[role=menuitem][aria-label="关闭标签页"]')
      ?.getAttribute("aria-disabled"),
  ).toBe("true");
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[role=menuitem][aria-label="在右侧新建标签页"]')!
      .click(),
  );
  const blank = find(tab("blank"));
  await act(async () => side.click());
  await middle(blank);
  expect(blank.isConnected).toBe(false);
  expect(side.getAttribute("aria-selected")).toBe("true");
  expect(find<HTMLTextAreaElement>("textarea").value).toBe("retain this");
  await edit("");
  await right(side);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="关闭标签页"]')!.click(),
  );
  expect(side.isConnected).toBe(false);
});
