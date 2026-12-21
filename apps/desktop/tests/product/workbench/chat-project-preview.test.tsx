// @vitest-environment jsdom
import { editTextarea } from "../../support/editTextarea";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Sidebar } from "@renderer/features/app/components/sidebar/Sidebar";
import { Home } from "@renderer/features/home/components/Home";
import { GitSettings } from "@renderer/features/settings/components/git/GitSettings";
import { GitMutationForms } from "@renderer/features/git/components/GitMutationForms";
import { getConversationHistory } from "@renderer/services/conversations/conversation";
import { getProjectDirectory, getProjectFile } from "@renderer/services/projectTools/files";
import { sendSideChat } from "@renderer/services/conversations/sidechat";
import { projectFileErrors, type ProjectFile } from "@shared/workspace/projectFiles";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  subscribeConversation: () => () => {},
}));
vi.mock("@renderer/services/projectTools/files", () => ({
  getProjectFile: vi.fn(),
  getProjectDirectory: vi.fn(),
  prepareProjectDirectory: () => () => {},
}));
vi.mock("@renderer/services/projectTools/gitWorktree", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@renderer/services/projectTools/gitWorktree")>()),
  getGitWorktreeStatus: async () => ({ isRepository: false, entries: [], truncated: false }),
}));
vi.mock("@renderer/services/conversations/sidechat", () => ({
  sendSideChat: vi.fn(),
  resetSideChat: vi.fn(),
}));
vi.mock("@renderer/services/permissions/mainChatPermissions", () => ({
  getMainChatPermissionModes: async () => ["read-only", "request-approval"],
}));
const noop = () => {};
const project = "D:\\work\\one";
const props: ComponentProps<typeof Home> = {
  workspace: { path: project, name: "one" },
  desktop: true,
  loading: false,
  selecting: false,
  switching: false,
  busy: false,
  selectionVersion: 0,
  error: "",
  navigationLock: "",
  navigationError: "",
  projectsError: "",
  projectsLoaded: true,
  registeredProjectCount: 1,
  projects: [],
  navigation: { activeThreadId: "thread", threads: [] },
  choose: vi.fn(),
  chooseForNewChat: vi.fn(),
  refresh: vi.fn(),
  setNavigationLock: noop,
  projectNavigationLock: "",
  setProjectNavigationLock: noop,
  refreshProjects: vi.fn(),
  onOpenProject: vi.fn(),
  onActivate: vi.fn(),
  activate: vi.fn(),
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = (extra: Partial<typeof props> = {}) =>
  act(async () => root.render(<Home {...props} {...extra} />));
const node = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
const link = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>(".chat-reply button")].find(
    (b) => b.textContent === name,
  )!;
const activate = (button: HTMLButtonElement) =>
  act(async () => {
    button.focus();
    button.click();
  });
beforeEach(async () => {
  localStorage.removeItem("codexBun.tools.open:" + project);
  localStorage.removeItem("codexBun.browser.file");
  vi.resetAllMocks();
  vi.mocked(getProjectDirectory).mockResolvedValue({
    relativePath: "",
    entries: [],
    truncated: false,
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await import("@renderer/features/messages/components/MessageMarkdown");
  const route = { threadId: "thread", turnId: "turn" };
  vi.mocked(getConversationHistory).mockResolvedValue([
    {
      ...route,
      imageCount: 1,
      prompt: "check",
      status: "completed",
      events: [
        {
          ...route,
          type: "message",
          itemId: "reply",
          text: "[Old](/D:/work/one/old.md) [New](docs/new.md) [查看实际效果](<D:/work/one/artifacts/dark.png>) [规格文档](docs/spec.docx)",
        },
      ],
    },
  ]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

test("saved Git instructions reach only the current project draft and leave commit approval separate", async () => {
  const run = vi.fn(async () => true);
  const status = {
    branch: "main",
    isRepository: true,
    truncated: false,
    entries: [{ path: "sample.ts", group: "staged" as const, status: "M" }],
  };
  const show = (workspacePath: string) =>
    act(async () =>
      root.render(
        <>
          <Home {...props} />
          <GitSettings />
          <GitMutationForms status={status} workspacePath={workspacePath} busy={false} run={run} />
        </>,
      ),
    );
  const find = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
  await show("other");
  const instructions = node<HTMLTextAreaElement>('form[aria-label="提交说明生成指令"] textarea');
  const editor = node<HTMLTextAreaElement>(".composer textarea");
  await act(async () => {
    editTextarea(instructions, "使用中文和 Conventional Commits");
    editTextarea(editor, "已有草稿");
  });
  await activate(find("保存指令"));
  await activate(find("在聊天中起草提交说明"));
  expect(editor.value).toBe("已有草稿");
  expect(document.querySelector('.app-notification[data-type="info"]')?.textContent).toContain(
    "请打开此项目可编辑的普通聊天",
  );
  await show(project);
  await activate(find("在聊天中起草提交说明"));
  expect(editor.value).toMatch(/^已有草稿\n\n.*git diff --cached/s);
  expect(editor.value).toContain("使用中文和 Conventional Commits");
  expect(document.querySelector('.app-notification[data-type="success"]')?.textContent).toContain(
    "已加入聊天草稿",
  );
  expect(find("确认提交…").disabled).toBe(true);
  expect(run).not.toHaveBeenCalled();
  await act(async () => editTextarea(instructions, ""));
  await activate(find("保存指令"));
  await act(async () => editTextarea(editor, ""));
  await activate(find("在聊天中起草提交说明"));
  expect(editor.value).toContain("git diff --cached");
  expect(editor.value).not.toContain("Conventional Commits");
});

test("main reply opens only the requested project preview, ignores older results and returns to the reader", async () => {
  const slow = Promise.withResolvers<ProjectFile>();
  vi.mocked(getProjectFile)
    .mockReturnValueOnce(slow.promise)
    .mockRejectedValueOnce(new Error(projectFileErrors.binary))
    .mockResolvedValueOnce({ relativePath: "docs/new.md", text: "fresh" });
  await render();
  const editor = node<HTMLTextAreaElement>(".composer textarea"),
    transcript = node(".chat-transcript");
  await act(async () => {
    editTextarea(editor, "unsent");
    transcript.scrollTop = 120;
    transcript.dispatchEvent(new Event("scroll"));
  });
  expect(getProjectFile).not.toHaveBeenCalled();
  await activate(link("Old"));
  expect(getProjectFile).toHaveBeenCalledExactlyOnceWith(project, "old.md");
  expect(node('.project-file-preview [role="status"]')).not.toBeNull();
  await activate(link("New"));
  const currentPreview = '[data-tool-panel="file"]:not([hidden]) .project-file-preview';
  expect(node(`${currentPreview} [role="alert"]`).textContent).toBe(projectFileErrors.binary);
  await act(async () => slow.resolve({ relativePath: "old.md", text: "stale" }));
  expect(node(currentPreview).textContent).not.toContain("stale");
  expect(node('[data-tool-panel="file"][hidden]').hasAttribute("inert")).toBe(true);
  await activate(link("New"));
  expect(getProjectFile).toHaveBeenLastCalledWith(project, "docs/new.md");
  expect(node(`${currentPreview} pre`).textContent).toBe("fresh");
  expect(getProjectDirectory).not.toHaveBeenCalled();
  expect(node(".project-files-list")).toBeNull();
  expect(node('[role="tab"][aria-selected="true"]').textContent).toBe("new.md");
  expect(host.querySelectorAll('[role="tab"][data-tool="file"]')).toHaveLength(2);
  await activate(node('button[aria-label="关闭右侧栏"]'));
  expect(document.activeElement).toBe(link("New"));
  expect(node(".composer textarea")).toBe(editor);
  expect(editor.value).toBe("unsent");
  expect(node(".chat-transcript")).toBe(transcript);
  expect(transcript.scrollTop).toBe(120);
});

test("opens a project image in a named tab and reuses the tab on the next click", async () => {
  const imageUrl = "data:image/png;base64,iVBORw0KGgo=";
  vi.mocked(getProjectFile).mockResolvedValue({ relativePath: "artifacts/dark.png", imageUrl });
  await render();
  for (let i = 0; i < 2; i++) await activate(link("查看实际效果"));
  expect(node('[role="tab"][aria-selected="true"]').textContent).toBe("dark.png");
  expect(host.querySelectorAll('[role="tab"][data-tool="file"]')).toHaveLength(1);
  expect(node<HTMLImageElement>(".project-preview-image").src).toBe(imageUrl);
  expect(getProjectFile).toHaveBeenLastCalledWith(project, "artifacts/dark.png");
  expect(getProjectDirectory).not.toHaveBeenCalled();
});

test("a pending workspace switch removes open actions; its successor never displays the old read", async () => {
  const slow = Promise.withResolvers<ProjectFile>();
  vi.mocked(getProjectFile)
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce({ relativePath: "docs/new.md", text: "second workspace" });
  await render();
  await activate(link("Old"));
  await render({ selecting: true });
  expect(link("New")).toBeUndefined();
  const path = "D:\\work\\two";
  const workspace = { path, name: "two" };
  // The project selection first publishes the destination, then its own catalog.
  await render({ workspace, navigation: null, selectionVersion: 1 });
  expect(node(".project-file-preview")).toBeNull();
  expect(link("Old")).toBeUndefined();
  expect(link("New")).toBeUndefined();
  const threadId = "second-thread";
  vi.mocked(getConversationHistory).mockResolvedValueOnce([
    {
      threadId,
      turnId: "second-turn",
      status: "completed",
      prompt: "check the second project",
      imageCount: 0,
      events: [
        {
          type: "message",
          threadId,
          turnId: "second-turn",
          itemId: "second-reply",
          text: "[New](docs/new.md)",
        },
      ],
    },
  ]);
  await render({
    workspace,
    navigation: { activeThreadId: threadId, threads: [] },
    selectionVersion: 1,
  });
  expect(link("New")).toBeDefined();
  await activate(link("New"));
  await act(async () =>
    slow.resolve({ relativePath: "old.md", text: "late from first workspace" }),
  );
  expect(getProjectFile).toHaveBeenLastCalledWith(path, "docs/new.md");
  expect(node(".project-file-preview pre").textContent).toBe("second workspace");
  expect(host.textContent).not.toContain("late from first workspace");
  expect(node('.project-file-preview [role="alert"]')).toBeNull();
});

test("the same reply destination stays text in the side conversation", async () => {
  vi.mocked(sendSideChat).mockResolvedValue({ text: "[New](docs/new.md)" });
  await render();
  await activate(node('button[aria-label="显示标签页"]'));
  await activate(
    [...host.querySelectorAll<HTMLButtonElement>(".tools-cards button")].find(
      (b) => b.textContent === "侧边聊天",
    )!,
  );
  await act(async () => {
    const editor = node<HTMLTextAreaElement>(".sidechat textarea");
    editTextarea(editor, "check");
    editor.form!.requestSubmit();
  });
  expect(node(".sidechat .message-markdown").textContent).toContain("New");
  expect(node(".sidechat .message-markdown button, .sidechat .message-markdown a")).toBeNull();
  expect(getProjectFile).not.toHaveBeenCalled();
});

test("tab-panel shortcut toggles the same control and ignores modal and repeated input", async () => {
  await render();
  const toggle = node<HTMLButtonElement>(".project-tools-toggle");
  const panel = node("#project-tools-panel");
  const key = async (repeat = false) =>
    act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "B",
          ctrlKey: true,
          shiftKey: true,
          repeat,
          cancelable: true,
        }),
      );
    });
  expect(toggle.getAttribute("aria-controls")).toBe(panel.id);
  await key();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await key(true);
  const modal = host.appendChild(document.createElement("dialog"));
  modal.open = true;
  await key();
  expect(panel.hidden).toBe(false);
  modal.remove();
  await key();
  expect(panel.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
});

test("closing summary immediately disables interaction; rapid reopening cancels delayed removal", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: no-preference)",
    addEventListener: noop,
    removeEventListener: noop,
  }));
  await render();
  const toggle = node<HTMLButtonElement>(".thread-summary-trigger");
  const surface = node(".thread-summary-surface");
  await activate(toggle);
  vi.useFakeTimers();
  try {
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await activate(toggle);
    expect(surface.hidden).toBe(false);
    expect(surface.hasAttribute("inert")).toBe(true);
    expect(surface.getAttribute("aria-hidden")).toBe("true");
    await activate(toggle);
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(surface.hidden).toBe(false);
    expect(surface.hasAttribute("inert")).toBe(false);
    await activate(toggle);
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(surface.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle);
  } finally {
    vi.useRealTimers();
  }
});

test("opens a document Markdown link in the bounded preview even with the external editor preference", async () => {
  localStorage.setItem("codexBun.browser.file", "editor");
  vi.mocked(getProjectFile).mockResolvedValue({
    relativePath: "docs/spec.docx",
    documentText: "保留的规格正文",
    documentPage: { kind: "docx", page: 1, pageCount: 2, truncated: false },
  });
  await render();
  await activate(link("规格文档"));
  expect(getProjectFile).toHaveBeenCalledExactlyOnceWith(project, "docs/spec.docx", {
    kind: "docx",
    page: 1,
  });
  expect(node('[data-tool-panel="file"] .project-file-preview').textContent).toContain(
    "保留的规格正文",
  );
  expect(getProjectDirectory).not.toHaveBeenCalled();
});

test("file launcher retains the editor draft while toggling the tree without a sidebar shortcut", async () => {
  const workspace = props.workspace!;
  const showWorkspace = (next = workspace) =>
    act(async () =>
      root.render(
        <>
          <Sidebar
            workspace={next}
            desktop
            loading={false}
            navigation={null}
            busy={false}
            navigationError=""
            projects={[]}
            projectsError=""
            onChoose={noop}
            onChooseForNewChat={async () => false}
            onActivate={async () => false}
            onRevealMainChat={noop}
            onRefresh={noop}
            onProjectsRefresh={noop}
            onOpenProject={noop}
          />
          <Home {...props} workspace={next} />
        </>,
      ),
    );
  vi.mocked(getProjectDirectory).mockResolvedValue({
    relativePath: "",
    entries: [{ name: "entry.txt", relativePath: "entry.txt", kind: "file" }],
    truncated: false,
  });
  vi.mocked(getProjectFile).mockResolvedValue({ relativePath: "entry.txt", text: "original" });
  await showWorkspace();
  expect(host.querySelector('button[aria-label="打开当前项目文件"]')).toBeNull();
  const open = node<HTMLButtonElement>(".project-tools-toggle");
  await activate(open);
  await activate(
    [...host.querySelectorAll<HTMLButtonElement>(".tools-cards button")].find(
      (button) => button.textContent === "文件",
    )!,
  );
  await activate(node<HTMLButtonElement>('button[title="entry.txt"]'));
  await activate(
    [...host.querySelectorAll<HTMLButtonElement>(".project-file-preview button")].find(
      (button) => button.textContent === "编辑",
    )!,
  );
  const editor = node<HTMLTextAreaElement>(".project-file-preview textarea");
  await act(async () => editTextarea(editor, "draft from sidebar"));
  const tree = node<HTMLButtonElement>('button[aria-label="文件树"]');
  await activate(tree);
  expect(tree.getAttribute("aria-expanded")).toBe("false");
  await activate(tree);
  expect(tree.getAttribute("aria-expanded")).toBe("true");
  expect(node(".project-file-preview textarea")).toBe(editor);
  expect(editor.value).toBe("draft from sidebar");
  expect(host.querySelectorAll('[role="tab"][data-tool="files"]')).toHaveLength(1);
  await activate(node('button[aria-label="关闭右侧栏"]'));
  expect(document.activeElement).toBe(open);
  await showWorkspace({ kind: "projectless", path: "local-chat:", name: "Local" });
  expect(host.querySelector('button[aria-label="打开当前项目文件"]')).toBeNull();
});
