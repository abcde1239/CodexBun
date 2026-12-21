// @vitest-environment jsdom
import { editTextarea } from "../../support/editTextarea";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { test, expect, vi } from "vite-plus/test";
import { getGitWorktreeStatus } from "@renderer/services/projectTools/gitWorktree";
import { Home } from "@renderer/features/home/components/Home";
import {
  getConversationHistory,
  decideFileApproval,
  submitMessage,
} from "@renderer/services/conversations/conversation";
import type { RestoredTurn } from "@shared/conversation/conversation";
import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  subscribeConversation: () => () => {},
  decideFileApproval: vi.fn(),
  submitMessage: vi.fn(),
  interruptTurn: vi.fn(),
}));
vi.mock("@renderer/services/projectTools/gitWorktree", () => ({
  getGitWorktreeStatus: vi.fn(),
  getGitWorktreeDiff: vi.fn(),
}));
function turn(id: string): RestoredTurn {
  return {
    threadId: "thread-a",
    turnId: id,
    prompt: id,
    status: "completed",
    events: [
      {
        type: "fileChange",
        stage: "completed",
        status: "declined",
        threadId: "thread-a",
        turnId: id,
        itemId: "patch",
        changes: [{ path: `${id}.txt`, operation: "add", diff: `body of ${id}` }],
      },
    ],
  };
}
function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  vi.mocked(getGitWorktreeStatus).mockResolvedValue({
    isRepository: false,
    branch: null,
    entries: [],
    truncated: false,
  });
  localStorage.clear();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const noop = vi.fn();
  const props: WindowWorkspace = {
    workspace: { name: "demo", path: "demo" },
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
    navigation: null,
    choose: noop,
    chooseForNewChat: noop,
    refresh: noop,
    setNavigationLock: noop,
    projectNavigationLock: "",
    setProjectNavigationLock: noop,
    refreshProjects: noop,
    onOpenProject: noop,
    onActivate: noop,
    activate: noop,
  };
  const cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  };
  return { root, host, props, cleanup };
}

test("the review tab follows the selected turn and closes on thread switch without deciding or submitting", async () => {
  const { root, host, props, cleanup } = setup();
  try {
    vi.mocked(getConversationHistory)
      .mockResolvedValueOnce([turn("first"), turn("second")])
      .mockResolvedValueOnce([]);
    await act(async () =>
      root.render(<Home {...props} navigation={{ activeThreadId: "thread-a", threads: [] }} />),
    );
    const [a, b] = host.querySelectorAll<HTMLButtonElement>(".turn-review-trigger");
    const panel = () => host.querySelector('[aria-label="本回合变更"]');
    const tab = () => host.querySelector('[role="tab"][data-tool="turn-review"]');
    act(() => a.click());
    expect(tab()?.getAttribute("aria-selected")).toBe("true");
    expect(panel()?.closest("[role=tabpanel]")?.id).toBe(tab()?.getAttribute("aria-controls"));
    expect(panel()?.textContent).toContain("first.txt");
    expect(panel()?.textContent).toContain("已拒绝");
    expect(panel()?.textContent).not.toContain("second.txt");
    act(() => b.click());
    expect(panel()?.textContent).not.toContain("first.txt");
    expect(panel()?.textContent).toContain("second.txt");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="关闭变更标签"]')?.click());
    expect(panel()).toBeNull();
    expect(tab()).toBeNull();
    expect(document.activeElement).toBe(b);
    act(() => b.click());
    await act(async () =>
      root.render(
        <Home
          {...props}
          navigation={{ activeThreadId: "thread-b", threads: [] }}
          selectionVersion={1}
        />,
      ),
    );
    expect(panel()).toBeNull();
    expect(tab()).toBeNull();
    expect(host.textContent).not.toContain("second.txt");
    expect(decideFileApproval).not.toHaveBeenCalled();
    expect(submitMessage).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

test("terminal turns summarize successful edits and open a selected file in the review tab", async () => {
  const { root, host, props, cleanup } = setup();
  const restored = turn("edited");
  const declined = restored.events[0]!;
  if (declined.type !== "fileChange") throw new Error("Expected a file activity fixture");
  restored.events.push(
    {
      ...declined,
      itemId: "writes",
      status: "completed",
      changes: [
        { path: "alpha.txt", operation: "add", diff: "first\nsecond\n" },
        ...["beta", "gamma", "delta"].map((name) => ({
          path: `${name}.txt`,
          operation: "add" as const,
          diff: "one line\n",
        })),
      ],
    },
    {
      ...declined,
      itemId: "edit-alpha",
      status: "completed",
      changes: [
        {
          path: "alpha.txt",
          operation: "update",
          movePath: null,
          diff: "@@ -1 +1,2 @@\n-first\n+FIRST\n+third\n",
        },
      ],
    },
  );
  try {
    vi.mocked(getConversationHistory).mockResolvedValueOnce([restored]);
    await act(async () =>
      root.render(<Home {...props} navigation={{ activeThreadId: "thread-a", threads: [] }} />),
    );
    const card = host.querySelector(".turn-change-summary")!;
    expect(card.querySelector("strong")?.textContent).toBe("已编辑 4 个文件");
    expect(card.querySelector(".turn-change-counts")?.textContent).toBe("+7 −1");
    expect(card.textContent).not.toContain("edited.txt");
    expect(card.querySelectorAll(":scope > ul > li")).toHaveLength(3);
    const firstFile = card.querySelector<HTMLButtonElement>(".turn-change-file")!;
    const hoverFile = () =>
      act(() => {
        firstFile.dispatchEvent(
          Object.assign(new MouseEvent("pointerover", { bubbles: true }), { pointerType: "mouse" }),
        );
      });
    hoverFile();
    const preview = card.querySelector(".turn-change-preview")!;
    expect(preview.querySelector("header")?.textContent).toContain("alpha.txt");
    expect(preview.querySelectorAll(".review-code")).toHaveLength(2);
    expect(preview.querySelector('[data-kind="delete"] code')?.textContent).toBe("first");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(card.querySelector(".turn-change-preview")).toBeNull();
    const showMore = card.querySelector("details")!;
    expect(showMore.open).toBe(false);
    expect(showMore.querySelector("summary")?.textContent).toBe("再显示 1 个文件");
    await act(async () => {
      showMore.open = true;
      showMore.dispatchEvent(new Event("toggle"));
    });
    expect(showMore.querySelector("summary")?.textContent).toBe("收起文件");
    const file = showMore.querySelector<HTMLButtonElement>("button")!;
    await act(async () => file.click());
    const panel = host.querySelector('[aria-label="本回合变更"]')!;
    expect(
      panel.querySelector('.review-file-heading[aria-expanded="true"]')?.textContent,
    ).toContain("delta.txt");
    expect(panel.querySelector(".turn-review-list")?.textContent).toContain("delta.txt");
    expect(panel.querySelector(".turn-review-list")?.textContent).not.toContain("alpha.txt");
    await act(async () => card.querySelector<HTMLButtonElement>(".turn-review-trigger")?.click());
    expect(host.querySelectorAll('[role="tab"][data-tool="turn-review"]')).toHaveLength(1);
    const edits = [...host.querySelectorAll<HTMLButtonElement>(".review-file-heading")].filter(
      (b) => b.title === "alpha.txt",
    );
    expect(edits).toHaveLength(2);
    await act(async () => edits[1].click());
    const code = host.querySelector(".review-code")!;
    expect(code.querySelector('[data-kind="add"] code')?.textContent).toBe("FIRST");
    expect(code.querySelector('[data-kind="delete"] code')?.textContent).toBe("first");
    expect(panel.querySelector(".git-patch-layout-toggle")).toBeNull();
    expect(host.querySelector('[data-tool-panel="files"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>(".tools-add")!.click());
    expect(host.querySelector('[data-tool-panel="blank"] .tools-cards')).not.toBeNull();
    hoverFile();
    expect(card.querySelector(".turn-change-preview")).toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-tool="turn-review"]')!.click(),
    );
    expect(host.querySelector(".review-code")).toBe(code);
  } finally {
    await cleanup();
  }
});

test("conversation summary opens a real repository tab, not turn review, and does not own the draft", async () => {
  const { root, host, props, cleanup } = setup();
  const trigger = () => host.querySelector<HTMLButtonElement>(".thread-summary-trigger")!;
  const summary = () => host.querySelector<HTMLElement>(".thread-summary")!;
  const surface = () => host.querySelector<HTMLElement>(".thread-summary-surface")!;
  const section = () => summary().querySelector<HTMLButtonElement>(".thread-summary-section")!;
  const repo = () => summary().querySelector<HTMLButtonElement>(".thread-summary-repo")!;
  const tools = () => host.querySelector<HTMLElement>(".project-tools")!;
  const navigation = (activeThreadId: string | null) => ({ activeThreadId, threads: [] });
  const click = async (button: HTMLButtonElement) => {
    await act(async () => button.click());
  };
  try {
    vi.mocked(getConversationHistory)
      .mockResolvedValueOnce([turn("first"), turn("second")])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    vi.mocked(getGitWorktreeStatus)
      .mockClear()
      .mockResolvedValue({
        isRepository: true,
        branch: "demo-main",
        stagedLines: { added: 0, removed: 12 },
        entries: [],
        truncated: false,
      });
    await act(async () => root.render(<Home {...props} navigation={navigation("thread-a")} />));
    expect(trigger().getAttribute("aria-controls")).toBe(surface().id);
    expect(surface().hidden).toBe(true);
    expect(getGitWorktreeStatus).not.toHaveBeenCalled();
    await click(trigger());
    expect(summary().querySelector(".thread-summary-title")?.textContent).toBe("摘要");
    expect(surface().hidden).toBe(false);
    expect(getGitWorktreeStatus).toHaveBeenCalledWith("demo");
    const composer = host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    act(() => {
      editTextarea(composer, "保留这份草稿");
    });
    expect(surface().hidden).toBe(false);
    expect(section().getAttribute("aria-expanded")).toBe("true");
    expect(repo().parentElement?.hidden).toBe(false);
    expect(repo().textContent).toContain("demo · demo-main");
    expect(repo().textContent).toContain("+0 -12");
    expect(summary().textContent).not.toContain("second.txt");
    expect(getGitWorktreeStatus).toHaveBeenCalledExactlyOnceWith("demo");
    await click(section());
    expect(section().getAttribute("aria-expanded")).toBe("false");
    expect(repo().parentElement?.hidden).toBe(true);
    await click(section());
    const originalSummary = summary();
    await click(repo());
    expect(surface().hidden).toBe(true);
    expect(tools().hidden).toBe(false);
    expect(
      tools().querySelector('[role="tab"][data-tool="changes"]')?.getAttribute("aria-selected"),
    ).toBe("true");
    expect(host.querySelector('[aria-label="本回合变更"]')).toBeNull();
    expect(host.querySelector(".project-surfaces")?.getAttribute("data-tools-expanded")).toBe(
      "false",
    );
    await click(tools().querySelector<HTMLButtonElement>('[aria-label="关闭更改标签"]')!);
    expect(surface().hidden).toBe(false);
    expect(tools().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
    expect(summary()).toBe(originalSummary);
    expect(section().getAttribute("aria-expanded")).toBe("true");
    // A pinned summary also yields to the Changes tab, and can be opened alongside it.
    await click(repo());
    expect(surface().hidden).toBe(true);
    vi.mocked(getGitWorktreeStatus).mockResolvedValue({
      isRepository: true,
      branch: "demo-main",
      truncated: false,
      entries: [{ group: "untracked", status: "?", path: "private" }],
    });
    const tabsBeforeSummary = [...tools().querySelectorAll('[role="tab"]')];
    await click(trigger());
    expect(surface().hidden).toBe(false);
    expect(tools().hidden).toBe(false);
    expect(trigger().getAttribute("aria-label")).toBe("主对话摘要");
    expect(tools().querySelector(".thread-summary-trigger")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(trigger().getAttribute("aria-controls")!)).toBe(surface());
    expect([...tools().querySelectorAll('[role="tab"]')]).toEqual(tabsBeforeSummary);
    expect(surface().closest("#main-chat-pane")).not.toBeNull();
    expect(host.querySelectorAll(".thread-summary-surface")).toHaveLength(1);
    await act(async () => composer.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(surface().hidden).toBe(false);
    await click(tools().querySelector<HTMLButtonElement>('[aria-label="关闭右侧栏"]')!);
    expect(document.activeElement).toBe(trigger());
    expect(surface().hidden).toBe(false);
    await act(async () => {
      repo().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(document.activeElement).toBe(trigger());
    expect(surface().hidden).toBe(true);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(trigger().getAttribute("aria-controls")!)).toBe(surface());
    expect(host.querySelector(".composer textarea")).toBe(composer);
    expect(composer.value).toBe("保留这份草稿");
    await click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(surface().hidden).toBe(false);
    expect(repo().textContent).toBe("demo · demo-main");
    expect(repo().querySelector(".thread-summary-lines")).toBeNull();
    await click(trigger());
    await act(async () =>
      root.render(<Home {...props} navigation={navigation("thread-b")} selectionVersion={1} />),
    );
    expect(surface().hidden).toBe(true);
    await act(async () =>
      root.render(<Home {...props} navigation={navigation("thread-a")} selectionVersion={2} />),
    );
    expect(surface().hidden).toBe(true);
    await act(async () =>
      root.render(<Home {...props} navigation={navigation(null)} selectionVersion={3} />),
    );
    expect(trigger()).toBeNull();
  } finally {
    await cleanup();
  }
});

test("session sources survive Git errors but never follow navigation to another thread", async () => {
  const { root, host, props, cleanup } = setup();
  const render = async (id: string, version: number) => {
    await act(async () =>
      root.render(
        <Home
          {...props}
          navigation={{ activeThreadId: id, threads: [] }}
          selectionVersion={version}
        />,
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".thread-summary-trigger")!.click(),
    );
    return host.querySelector<HTMLElement>(".thread-summary")!;
  };
  try {
    const recorded: RestoredTurn = {
      ...turn("attached"),
      imageCount: 2,
      imageAttachments: [{ index: 0, name: "attached.png", url: "data:image/png;base64,AA==" }],
      fileAttachments: [{ index: 0, name: "note.md" }],
      events: [
        {
          type: "generatedArtifact",
          threadId: "thread-a",
          turnId: "attached",
          itemId: "plot",
          filename: "plot.png",
          width: 1,
          height: 1,
          base64: "AA==",
        },
        {
          type: "commandCompleted",
          threadId: "thread-a",
          turnId: "attached",
          itemId: "read",
          command: "read command",
          cwd: "demo",
          status: "completed",
          aggregatedOutput: null,
          exitCode: 0,
          fileSourceLabels: ["docs/guide.md"],
        },
        {
          type: "childThreadsCreated",
          threadId: "thread-a",
          turnId: "attached",
          childThreadIds: ["0198eb48-8953-7f24-9acc-000000000002"],
        },
      ],
    };
    vi.mocked(getConversationHistory).mockReset().mockResolvedValue([recorded]);
    vi.mocked(getGitWorktreeStatus).mockRejectedValue(new Error("unavailable"));
    const panel = await render("thread-a", 0);
    expect(panel.textContent).toContain("暂时无法读取项目更改");
    const output = [...panel.querySelectorAll("button")].find(
      (button) => button.textContent === "plot.png",
    )!;
    expect(output.getAttribute("aria-expanded")).toBe("false");
    await act(async () => output.click());
    expect(panel.querySelector(".generated-artifact img")?.getAttribute("src")).toBe(
      "data:image/png;base64,AA==",
    );
    expect(
      panel
        .querySelector('.thread-summary-sources [aria-label="查看 attached.png"] img')
        ?.getAttribute("src"),
    ).toBe("data:image/png;base64,AA==");
    expect(panel.querySelector(".thread-summary-sources .user-file-attachment")?.textContent).toBe(
      "note.md",
    );
    const section = panel.querySelector<HTMLButtonElement>(".thread-summary-sources button")!;
    const rows = document.getElementById(section.getAttribute("aria-controls")!)!;
    const children = panel.querySelector<HTMLButtonElement>(".thread-summary-child-group button")!;
    expect(children.textContent).toContain("子智能体 · 1");
    expect(children.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(children.getAttribute("aria-controls")!)?.hidden).toBe(true);
    expect(section.getAttribute("aria-expanded")).toBe("true");
    expect(rows.hidden).toBe(false);
    expect(rows.textContent).toContain("图片附件 · 1 张");
    expect(rows.querySelectorAll("li")).toHaveLength(3);
    await act(async () => rows.querySelector<HTMLButtonElement>(".thread-summary-more")!.click());
    expect(rows.querySelector('[title="命令读取目标：docs/guide.md"]')?.textContent).toBe(
      "docs/guide.md",
    );
    expect(host.textContent?.match(/docs\/guide\.md/g)).toHaveLength(1);
    expect(
      rows.querySelector('[title="命令读取目标：docs/guide.md"]')?.closest("button, a"),
    ).toBeNull();
    await act(async () => section.click());
    expect(rows.hidden).toBe(true);
    const next = await render("thread-b", 1);
    expect(next.textContent).not.toContain("图片附件");
    expect(next.textContent).not.toContain("docs/guide.md");
    expect(next.textContent).not.toContain("plot.png");
    expect(next.querySelector('[data-layout="source"]')).toBeNull();
    expect(getConversationHistory).toHaveBeenCalledTimes(2);
  } finally {
    await cleanup();
  }
});

test("summary opens an explicit child through the selected route and restores the parent row", async () => {
  const { root, host, props, cleanup } = setup();
  const child = "0198eb48-8953-7f24-9acc-000000000002";
  const parent = "thread-a";
  const restored: RestoredTurn = {
    ...turn("spawn"),
    events: [
      {
        type: "childThreadsCreated",
        threadId: parent,
        turnId: "spawn",
        childThreadIds: [child, "C:/not-a-thread", child],
      },
    ],
  };
  let selected = parent;
  const render = (id: string, selectionVersion: number) => {
    selected = id;
    root.render(
      <Home
        {...props}
        navigation={{ activeThreadId: id, threads: [] }}
        selectionVersion={selectionVersion}
      />,
    );
  };
  const trigger = () => host.querySelector<HTMLButtonElement>(".thread-summary-trigger")!;
  const row = () => host.querySelector<HTMLButtonElement>(".thread-summary-child")!;
  const transcript = () => host.querySelector<HTMLElement>(".chat-transcript")!;
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
  const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
  try {
    vi.mocked(getConversationHistory)
      .mockReset()
      .mockImplementation(async () =>
        selected === child ? [{ ...turn("child history"), threadId: child }] : [restored],
      );
    vi.mocked(getGitWorktreeStatus).mockRejectedValue(new Error("unavailable"));
    const activate = (props.onActivate = vi.fn<WindowWorkspace["onActivate"]>());
    let rejectRoute!: (opened: boolean) => void;
    activate.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        rejectRoute = resolve;
      }),
    );
    activate.mockImplementationOnce(async () => {
      render(child, 1);
      return true;
    });
    await act(async () => render(parent, 0));
    await act(async () => trigger().click());
    const childGroup = () =>
      host.querySelector<HTMLButtonElement>(".thread-summary-child-group button")!;
    expect(childGroup().getAttribute("aria-expanded")).toBe("false");
    await act(async () => childGroup().click());
    expect(host.querySelectorAll(".thread-summary-child")).toHaveLength(1);
    await act(async () => row().click());
    expect(activate).toHaveBeenLastCalledWith(child, { reportError: false });
    expect(row().getAttribute("aria-disabled")).toBe("true");
    await act(async () => row().click());
    expect(activate).toHaveBeenCalledTimes(1);
    await act(async () => rejectRoute(false));
    expect(row().parentElement?.parentElement?.parentElement?.textContent).toContain(
      "子会话暂不可用",
    );
    expect(host.textContent).toContain("spawn");
    transcript().scrollTop = 85;
    await act(async () => row().click());
    expect(host.querySelector("h1")?.textContent).toContain("子会话 · 00000002");
    expect(host.querySelector(".project-bar > .child-agent-avatar")).not.toBeNull();
    expect(host.textContent).toContain("child history");
    expect(host.textContent).not.toContain("子会话暂不可用");
    expect(document.activeElement).toBe(trigger());
    if (trigger().getAttribute("aria-expanded") !== "true")
      await act(async () => trigger().click());
    const task = [...host.querySelectorAll<HTMLButtonElement>(".thread-summary-section")].find(
      (button) => button.textContent === "子会话首条消息",
    )!;
    expect(task.getAttribute("aria-expanded")).toBe("false");
    await act(async () => task.click());
    expect(host.querySelector(".thread-summary-task")?.textContent).toBe("child history");
    await act(async () => render(parent, 2));
    expect(host.textContent).not.toContain("子会话首条消息");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(childGroup().getAttribute("aria-expanded")).toBe("true");
    expect(row().closest("[hidden], [inert]")).toBeNull();
    expect(document.activeElement).toBe(row());
    await vi.waitFor(() => expect(transcript().scrollTop).toBe(85));
  } finally {
    height.mockRestore();
    scrollHeight.mockRestore();
    await cleanup();
  }
});

test("an empty automatic summary takes no space; manual choice wins over delayed content", async () => {
  const { root, host, props, cleanup } = setup();
  const git = Promise.withResolvers<Awaited<ReturnType<typeof getGitWorktreeStatus>>>();
  const history = Promise.withResolvers<RestoredTurn[]>();
  vi.mocked(getGitWorktreeStatus).mockReset().mockReturnValue(git.promise);
  vi.mocked(getConversationHistory).mockReset().mockReturnValue(history.promise);
  const trigger = () => host.querySelector<HTMLButtonElement>(".thread-summary-trigger")!;
  const surface = () => host.querySelector<HTMLElement>(".thread-summary-surface")!;
  try {
    await act(async () =>
      root.render(<Home {...props} navigation={{ activeThreadId: "thread-a", threads: [] }} />),
    );
    expect(host.querySelector(".chat-route-wait")).toBeTruthy();
    expect(surface()).toBeNull();
    await act(async () =>
      git.resolve({ isRepository: true, branch: "main", entries: [], truncated: false }),
    );
    expect(surface()).toBeNull();
    await act(async () => history.resolve([turn("restored")]));
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(surface().hidden).toBe(true);
    await act(async () => trigger().click());
    expect(surface().hidden).toBe(false);
    expect(surface().textContent).toContain("main");
    await act(async () => trigger().click());
    expect(surface().hidden).toBe(true);
  } finally {
    await cleanup();
  }
});

test.each([false, true])(
  "Git changes load only on demand and do not move the transcript (slow: %s)",
  async (slow) => {
    const { root, host, props, cleanup } = setup();
    const git = Promise.withResolvers<Awaited<ReturnType<typeof getGitWorktreeStatus>>>();
    vi.mocked(getGitWorktreeStatus).mockReset().mockReturnValue(git.promise);
    vi.mocked(getConversationHistory)
      .mockReset()
      .mockResolvedValue([turn("restored")]);
    const surface = () => host.querySelector<HTMLElement>(".thread-summary-surface")!;
    const trigger = () => host.querySelector<HTMLButtonElement>(".thread-summary-trigger")!;
    const transcript = () => host.querySelector<HTMLElement>(".chat-transcript")!;
    function expectSummaryOpen(open: boolean) {
      expect(surface().hidden).toBe(!open);
      expect(surface().hasAttribute("inert")).toBe(!open);
      expect(surface().getAttribute("aria-hidden")).toBe(String(!open));
      expect(trigger().getAttribute("aria-expanded")).toBe(String(open));
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () =>
        root.render(<Home {...props} navigation={{ activeThreadId: "thread-a", threads: [] }} />),
      );
      const reading = transcript();
      expect(reading.textContent).toContain("restored");
      expectSummaryOpen(false);
      expect(getGitWorktreeStatus).not.toHaveBeenCalled();
      await act(async () => trigger().click());
      await act(async () => vi.advanceTimersByTimeAsync(slow ? 251 : 249));
      expectSummaryOpen(true);
      await act(async () =>
        git.resolve({
          isRepository: true,
          branch: "main",
          entries: [{ group: "unstaged", path: "a.txt", status: "M" }],
          truncated: false,
        }),
      );
      expectSummaryOpen(true);
      expect(transcript()).toBe(reading);
      expect(surface().querySelector(".thread-summary-repo")?.textContent).toContain("main");
    } finally {
      try {
        await cleanup();
      } finally {
        vi.useRealTimers();
      }
    }
  },
);

test("binding a blank chat keeps the summary closed until opened or the thread is revisited", async () => {
  const { root, host, props, cleanup } = setup();
  vi.mocked(getConversationHistory).mockResolvedValue([]);
  vi.mocked(getGitWorktreeStatus).mockResolvedValue({
    isRepository: true,
    branch: "main",
    entries: [{ group: "unstaged", path: "a.txt", status: "M" }],
    truncated: false,
  });
  const render = (activeThreadId: string | null, selectionVersion: number) =>
    act(async () =>
      root.render(
        <Home
          {...props}
          navigation={{ activeThreadId, threads: [] }}
          selectionVersion={selectionVersion}
        />,
      ),
    );
  const trigger = () => host.querySelector<HTMLButtonElement>(".thread-summary-trigger")!;
  try {
    await render(null, 0);
    await render("thread-a", 0);
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger().click());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    await render(null, 1);
    await render("thread-a", 2);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
  } finally {
    await cleanup();
  }
});
