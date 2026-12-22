// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { useTranscriptScroll } from "@renderer/features/messages/hooks/useTranscriptScroll";
import { Chat } from "@renderer/features/threads/components/Chat";
import { ChatTranscript } from "@renderer/features/threads/components/ChatTranscript";
import { TurnMessages } from "@renderer/features/threads/components/messages/TurnMessages";
import { ThreadSummary } from "@renderer/features/threads/components/navigation/ThreadSummary";
import { RevealCommand, type CommandTarget } from "@renderer/features/threads/state/commandReveal";
import {
  loadedCheckChanges,
  ThreadCheckChanges,
} from "@renderer/features/threads/state/threadChecks";
import type { ProjectCheckEvidence } from "@codexbun/presentation/checks";
import { useState } from "react";
import { SideChatPanel } from "@renderer/features/sidechat/components/SideChatPanel";
import {
  getConversationHistory,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import { sendSideChat } from "@renderer/services/conversations/sidechat";
import type { RestoredTurn } from "@shared/conversation/conversation";
import type { ChatState } from "@renderer/features/threads/state/chatState";

vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
  subscribeConversation: vi.fn(() => () => {}),
  decideFileApproval: vi.fn(),
  interruptTurn: vi.fn(),
  submitMessage: vi.fn(),
}));
vi.mock("@renderer/services/conversations/sidechat", () => ({
  sendSideChat: vi.fn(),
  resetSideChat: vi.fn(),
}));

// jsdom has no layout. Provide clamped scroll geometry and deliver resize notifications
// only for targets that the renderer actually observes.
class TestResizeObserver {
  static active = new Set<TestResizeObserver>();
  private targets = new Set<Element>();
  private callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    TestResizeObserver.active.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    TestResizeObserver.active.delete(this);
  }
  static resize(target: Element) {
    act(() => {
      for (const ro of this.active) if (ro.targets.has(target)) ro.callback();
    });
  }
}

function dispatchScroll(viewport: HTMLDivElement) {
  act(() => {
    viewport.dispatchEvent(new Event("scroll"));
  });
}

function scrollGeometry(viewport: HTMLDivElement) {
  let top = 0;
  let height = 700;
  let visibleHeight = 200;
  Object.defineProperties(viewport, {
    clientHeight: { get: () => visibleHeight },
    scrollHeight: { get: () => height },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(height - visibleHeight, value));
      },
    },
  });
  return {
    grow(by: number) {
      height += by;
    },
    resizeViewportBy(by: number) {
      visibleHeight += by;
      // The browser clamps the offset before delivering scroll and resize events.
      viewport.scrollTop = top;
    },
    userScrollTo(value: number) {
      viewport.scrollTop = value;
      dispatchScroll(viewport);
    },
    bottom: () => height - visibleHeight,
  };
}

test("an explicit command jump opens the original folded activity in a loaded older turn", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const resumeFollowing = { current: null };
  const finish = vi.fn();
  const reveal = {
    turnId: "older",
    command: { threadId: "main", turnId: "older", itemId: "duplicate-command" },
    finish,
  };
  const row = (turnId: string, threadId = "main"): ChatState["turns"][number] => ({
    requestId: `${threadId}-${turnId}`,
    threadId,
    turnId,
    prompt: "repeated keyword",
    status: "completed",
    durationMs: 2000,
    items: [
      ...["another-command", "duplicate-command"].map((itemId) => ({
        kind: "command" as const,
        itemId,
        final: true,
        command: "same command",
        output: `${threadId}:${turnId}:${itemId}`,
        cwd: "",
        status: "completed" as const,
        exitCode: 0,
      })),
      { kind: "reply", final: true, text: "reply", phase: "final_answer" },
    ],
    approvals: [],
    closedApprovalKeys: [],
  });
  const turns = [
    row("older", "side"),
    row("older"),
    ...Array.from({ length: 14 }, (_, i) => row(`later-${i}`)),
  ];
  const render = (target?: typeof reveal) => (
    <ChatTranscript
      turns={turns}
      historyStatus="ready"
      reveal={target}
      resumeFollowing={resumeFollowing}
    >
      {(start) =>
        turns.slice(start).map((turn, offset) => (
          <article key={turn.requestId} data-turn-index={start + offset} tabIndex={-1}>
            <TurnMessages
              turn={turn}
              revealCommandId={
                target && target.command.threadId === turn.threadId && target.turnId === turn.turnId
                  ? target.command.itemId
                  : undefined
              }
            />
          </article>
        ))
      }
    </ChatTranscript>
  );
  try {
    await act(async () => root.render(render()));
    const pane = host.querySelector<HTMLDivElement>(".chat-transcript")!;
    scrollGeometry(pane);
    expect(host.querySelector('[data-turn-index="1"]')).toBeNull();
    await act(async () => root.render(render(reveal)));
    const selected = host.querySelector<HTMLDetailsElement>(
      '[data-turn-index="1"] details[data-command-id="duplicate-command"]',
    )!;
    expect(finish).toHaveBeenCalledExactlyOnceWith(true);
    expect(selected.open).toBe(true);
    expect(selected.parentElement?.closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(selected.querySelector("summary"));
    expect(host.querySelector('[data-turn-index="0"] details[data-command-id]')).toBeNull();
    await act(async () => root.render(render()));
    expect(selected.isConnected && selected.open).toBe(true);
    expect(selected.querySelector("pre")?.textContent).toBe("main:older:duplicate-command");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test("latest scoped check locates the original command and a re-run does not erase the earlier result", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const resumeFollowing = { current: null };
  const changedPaths = [
    { operation: "update" as const, path: "src/main.ts", movePath: null, diff: "+change" },
  ];
  function row(
    threadId: string,
    turnId: string,
    outcome: "passed" | "failed",
    label: string,
  ): ChatState["turns"][number] {
    const check: ProjectCheckEvidence = {
      id: "lint",
      label,
      threadId,
      turnId,
      itemId: "shell",
      outcome,
      freshness: "unknown",
      scope: ["src/main.ts"],
      ...(outcome === "failed" && { counts: { passed: 5, failed: 1, skipped: 2 } }),
    };
    return {
      requestId: `${threadId}-${turnId}`,
      status: "completed",
      prompt: "check",
      threadId,
      turnId,
      durationMs: 2000,
      approvals: [],
      closedApprovalKeys: [],
      items: [
        {
          kind: "command",
          itemId: "shell",
          final: true,
          command: "vp check " + "src/main.ts",
          output: `${turnId} output`,
          cwd: ".",
          status: outcome === "passed" ? "completed" : "failed",
          exitCode: outcome === "passed" ? 0 : 1,
          check,
        },
        { kind: "reply", itemId: "reply", text: "reply", final: true, phase: "final_answer" },
      ],
    };
  }
  const failing = row("main", "first", "failed", "文件检查");
  const passing = row("main", "second", "passed", "文件检查");
  const foreign = row("side", "after", "passed", "侧聊的检查");
  const change: ChatState["turns"][number] = {
    ...passing,
    turnId: "change",
    requestId: "change",
    items: [
      {
        kind: "fileChange",
        itemId: "edit",
        status: "completed",
        final: true,
        changes: changedPaths,
        checksChanged: [{ threadId: "main", turnId: "second", itemId: "shell" }],
      },
    ],
  };
  const unverified: ChatState["turns"][number] = {
    ...change,
    turnId: "ordinary",
    requestId: "ordinary",
    items: [
      {
        kind: "command",
        itemId: "shell",
        command: "vp check",
        cwd: ".",
        status: "completed",
        final: true,
        output: "ordinary output",
        exitCode: 0,
      },
    ],
  };
  function Fixture({ turns }: { turns: ChatState["turns"] }) {
    const [target, setTarget] = useState<CommandTarget>();
    const changes = loadedCheckChanges(turns);
    return (
      <>
        <RevealCommand.Provider value={setTarget}>
          <ThreadCheckChanges.Provider value={changes}>
            <ThreadSummary
              repository={{ phase: "unavailable" }}
              workspace={{ name: "fixture", path: "." }}
              visible
              threadId="main"
              turns={turns}
              onOpenChanges={() => {}}
              onEscape={() => {}}
            />
          </ThreadCheckChanges.Provider>
        </RevealCommand.Provider>
        <ChatTranscript
          turns={turns}
          historyStatus="ready"
          resumeFollowing={resumeFollowing}
          reveal={
            target && { turnId: target.turnId, command: target, finish: () => setTarget(undefined) }
          }
        >
          {turns.map((turn, index) => (
            <article key={turn.requestId} data-turn-index={index}>
              <TurnMessages
                turn={turn}
                checkChanges={changes}
                revealCommandId={
                  target?.threadId === turn.threadId && target?.turnId === turn.turnId
                    ? target?.itemId
                    : undefined
                }
              />
            </article>
          ))}
        </ChatTranscript>
      </>
    );
  }
  const checkLink = () => host.querySelector<HTMLButtonElement>("button.thread-summary-check")!;
  try {
    await act(async () => root.render(<Fixture turns={[failing, unverified, foreign]} />));
    const pane = host.querySelector<HTMLDivElement>(".chat-transcript")!;
    scrollGeometry(pane);
    expect(checkLink().textContent).toBe("文件检查 · 失败当前适用性未知");
    expect(host.querySelector(".thread-summary [role=status]")).toBeNull();
    await act(async () => checkLink().click());
    const original = host.querySelector<HTMLDetailsElement>(
      '[data-turn-index="0"] details[data-command-id]',
    )!;
    expect(document.activeElement).toBe(original.querySelector("summary"));
    expect(original.textContent).toContain("通过 5 · 失败 1 · 跳过 2");
    expect(
      [...host.querySelectorAll("pre")].filter((entry) => entry.textContent === "first output"),
    ).toHaveLength(1);

    await act(async () =>
      root.render(<Fixture turns={[failing, unverified, passing, change, foreign]} />),
    );
    expect(checkLink().textContent).toBe("文件检查 · 通过检查后有改动");
    expect(original.open && original.isConnected).toBe(true);
    await act(async () => checkLink().click());
    const rerun = host.querySelector<HTMLDetailsElement>(
      '[data-turn-index="2"] details[data-command-id]',
    )!;
    expect(document.activeElement).toBe(rerun.querySelector("summary"));
    expect(rerun.textContent).toContain("检查后有改动");
    expect(rerun.textContent).not.toContain("跳过");
    expect(original.textContent).toContain("first output");
    expect(rerun.textContent).toContain("second output");
    expect(host.querySelector("aside")?.textContent).not.toContain("侧聊的检查");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test("a body search jump focuses the original older turn even with identical text and a new tail", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const resumeFollowing = { current: null };
  const finish = vi.fn();
  const reveal = { turnId: "older", finish };
  const row = (turnId: string): ChatState["turns"][number] => ({
    requestId: turnId,
    threadId: "saved-thread",
    turnId,
    prompt: "repeated keyword",
    status: "completed",
    items: [],
    approvals: [],
    closedApprovalKeys: [],
  });
  const turns = [row("before"), row("older"), row("newer"), row("new-tail")];
  const render = (historyStatus: string, target = reveal, values = turns) => (
    <ChatTranscript
      turns={values}
      historyStatus={historyStatus}
      reveal={target}
      resumeFollowing={resumeFollowing}
    >
      {values.map(({ turnId, prompt }, index) => (
        <article key={turnId} data-turn-index={index} tabIndex={-1}>
          {prompt}
        </article>
      ))}
    </ChatTranscript>
  );
  try {
    await act(async () => root.render(render("loading", reveal, turns.slice(0, 3))));
    const pane = host.querySelector<HTMLDivElement>(".chat-transcript")!;
    const geometry = scrollGeometry(pane);
    const target = host.querySelector<HTMLElement>('[data-turn-index="1"]')!;
    target.getBoundingClientRect = () => ({ top: 140 - pane.scrollTop }) as DOMRect;
    expect(finish).not.toHaveBeenCalled();
    await act(async () => root.render(render("ready")));
    expect(finish).toHaveBeenCalledWith(true);
    expect(document.activeElement).toBe(target);
    expect(pane.scrollTop).toBe(128);
    geometry.grow(250);
    TestResizeObserver.resize(pane);
    expect(pane.scrollTop).toBe(128);
    const missing = vi.fn();
    await act(async () => root.render(render("ready", { turnId: "deleted", finish: missing })));
    expect(missing).toHaveBeenCalledExactlyOnceWith(false);
    expect(document.activeElement).toBe(target);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test("transcripts follow the tail through content and viewport reflow without pulling readers back", async () => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const history = Promise.withResolvers<RestoredTurn[]>();
  const text = "| Name |\n| --- |\n| One |\n| Two |";
  vi.mocked(getConversationHistory).mockReturnValue(history.promise);
  vi.mocked(sendSideChat).mockResolvedValue({ text });
  vi.mocked(submitMessage).mockImplementation(async ({ requestId }) => ({ requestId }));
  try {
    await act(async () =>
      root.render(
        <>
          <Chat workspacePath="fixture" />
          <SideChatPanel workspacePath="fixture" />
        </>,
      ),
    );
    const main = host.querySelector<HTMLDivElement>('[aria-label="对话记录"]')!;
    const side = host.querySelector<HTMLDivElement>('[role="log"]')!;
    const mainScroll = scrollGeometry(main);
    const sideScroll = scrollGeometry(side);
    await act(async () =>
      history.resolve([
        {
          threadId: "thread",
          turnId: "turn",
          prompt: "Main question",
          status: "completed",
          events: [{ type: "message", threadId: "thread", turnId: "turn", text }],
        },
      ]),
    );
    expect(main.scrollTop).toBe(mainScroll.bottom());
    const rail = host.querySelector<HTMLElement>('nav[aria-label="回合导航"]')!;
    const marker = rail.querySelector<HTMLButtonElement>('[aria-current="location"]')!;
    expect(marker.getAttribute("aria-label")).toContain("Main question");
    await act(async () => marker.focus());
    expect(rail.querySelector(".turn-nav-summary")?.textContent).toContain("Main question");
    expect(rail.querySelector(".turn-nav-summary")?.textContent).toContain("One");
    await act(async () => {
      marker.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.activeElement).toBe(main);
    expect(rail.querySelector(".turn-nav-summary")).toBeNull();
    function editDraft(draft: HTMLTextAreaElement, text: string) {
      return act(async () => {
        editTextarea(draft, text);
      });
    }
    await editDraft(
      host.querySelector<HTMLTextAreaElement>(".sidechat textarea")!,
      "Side question",
    );
    await act(async () => host.querySelector<HTMLButtonElement>(".sidechat-send")!.click());
    for (const viewport of [main, side]) {
      expect(viewport.querySelector("table")).not.toBeNull();
      expect(viewport.querySelector(".chat-reply-plain")).toBeNull();
    }
    const panes = [
      { viewport: main, scroll: mainScroll, content: main.querySelector(".chat-column")! },
      { viewport: side, scroll: sideScroll, content: side.querySelector(".sidechat-turn")! },
    ];
    for (const { viewport, scroll } of panes) expect(viewport.scrollTop).toBe(scroll.bottom());

    for (const { viewport, scroll, content } of panes) {
      scroll.grow(140);
      // A queued scroll event from the preceding programmatic jump can arrive after layout growth.
      dispatchScroll(viewport);
      TestResizeObserver.resize(content);
      expect
        .soft(viewport.scrollTop, `${viewport.className}: after content reflow`)
        .toBe(scroll.bottom());

      scroll.userScrollTo(300);
      scroll.grow(90);
      TestResizeObserver.resize(content);
      expect.soft(viewport.scrollTop, `${viewport.className}: while reading history`).toBe(300);

      scroll.userScrollTo(scroll.bottom());
      scroll.grow(90);
      TestResizeObserver.resize(content);
      expect
        .soft(viewport.scrollTop, `${viewport.className}: after returning to bottom`)
        .toBe(scroll.bottom());
    }

    // Composer attachment previews change the available transcript height. While
    // following, both viewport shrinkage and a clamp on expansion stay at the tail.
    mainScroll.resizeViewportBy(-90);
    TestResizeObserver.resize(main);
    expect(main.scrollTop).toBe(mainScroll.bottom());
    mainScroll.resizeViewportBy(90);
    dispatchScroll(main);
    TestResizeObserver.resize(main);
    expect(main.scrollTop).toBe(mainScroll.bottom());

    // An intentional upward move may precede its scroll event.
    const readingTop = mainScroll.bottom() - 60;
    main.scrollTop = readingTop;
    TestResizeObserver.resize(main);
    dispatchScroll(main);
    expect(main.scrollTop).toBe(readingTop);

    // A temporary larger viewport clamps the reader to its tail. Restoring the
    // original height must not pull them to the tail of the smaller viewport.
    mainScroll.resizeViewportBy(100);
    const clampedTop = mainScroll.bottom();
    expect(clampedTop).toBeLessThan(readingTop);
    expect(main.scrollTop).toBe(clampedTop);
    dispatchScroll(main);
    TestResizeObserver.resize(main);
    mainScroll.resizeViewportBy(-100);
    TestResizeObserver.resize(main);
    expect(main.scrollTop).toBe(clampedTop);

    // At a layout-clamped tail, End does not move the viewport or dispatch scroll.
    // End inside the table belongs to the nested reader, not the transcript.
    mainScroll.resizeViewportBy(100);
    dispatchScroll(main);
    main
      .querySelector(".markdown-table-wrap")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    mainScroll.grow(60);
    TestResizeObserver.resize(main);
    expect(main.scrollTop).toBe(clampedTop);

    mainScroll.resizeViewportBy(60);
    expect(main.scrollTop).toBe(mainScroll.bottom());
    main.focus();
    main.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    mainScroll.grow(60);
    TestResizeObserver.resize(main);
    expect(main.scrollTop).toBe(mainScroll.bottom());
    await act(async () => mainScroll.userScrollTo(80));
    const jump = host.querySelector<HTMLButtonElement>(".transcript-jump")!;
    expect(jump).not.toBeNull();
    await act(async () => jump.click());
    expect(main.scrollTop).toBe(mainScroll.bottom());
    expect(host.querySelector(".transcript-jump")).toBeNull();
    mainScroll.grow(75);
    TestResizeObserver.resize(main);
    expect(main.scrollTop).toBe(mainScroll.bottom());
    // Sending in the main pane deliberately re-enables following. A stream update
    // must still follow after React commits, without waiting for a resize notification.
    mainScroll.userScrollTo(300);
    const mainForm = host.querySelector<HTMLFormElement>('form[aria-label="消息输入区"]')!;
    await editDraft(mainForm.querySelector("textarea")!, "Main follow-up");
    mainScroll.grow(40);
    await act(async () =>
      mainForm.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    );
    expect(main.scrollTop).toBe(mainScroll.bottom());
    expect(mainForm.querySelector("textarea")!.value).toBe("");
    const { requestId, workspacePath } = vi.mocked(submitMessage).mock.calls[0]![0];
    const deliver = vi.mocked(subscribeConversation).mock.calls[0]![0];
    mainScroll.grow(120);
    await act(async () =>
      deliver({
        workspacePath,
        requestId,
        event: { type: "delta", threadId: "thread", turnId: "follow-up", text: "Streamed update" },
      }),
    );
    expect(main.textContent).toContain("Streamed update");
    expect(main.scrollTop).toBe(mainScroll.bottom());
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem("codexBun.permissions.showReadOnly");
    vi.unstubAllGlobals();
  }
  expect(TestResizeObserver.active.size).toBe(0);
});

async function withScrollHook(
  run: (
    viewport: HTMLDivElement,
    scroll: ReturnType<typeof scrollGeometry>,
    revise: () => Promise<void>,
  ) => Promise<void>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let revision = 0;
  function Transcript({ revision }: { revision: number }) {
    const { viewportRef, contentRef, onScroll } = useTranscriptScroll(revision);
    return (
      <div ref={viewportRef} onScroll={onScroll} tabIndex={0}>
        <div ref={contentRef} />
      </div>
    );
  }
  async function revise() {
    await act(async () => root.render(<Transcript revision={++revision} />));
  }
  try {
    await revise();
    const viewport = host.querySelector<HTMLDivElement>("[tabindex]")!;
    const scroll = scrollGeometry(viewport);
    TestResizeObserver.resize(viewport);
    expect(viewport.scrollTop).toBe(scroll.bottom());
    await run(viewport, scroll, revise);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

test("reading holds a paragraph through expansion, collapse and native scroll compensation", async () => {
  await withScrollHook(async (viewport, scroll, revise) => {
    const paragraph = viewport.firstElementChild!.appendChild(document.createElement("p"));
    let y = 410;
    paragraph.getBoundingClientRect = () => new DOMRect(0, y - viewport.scrollTop, 300, 60);
    const previous = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    document.elementFromPoint = () => paragraph;
    try {
      scroll.userScrollTo(400);
      y += 80;
      scroll.grow(80);
      TestResizeObserver.resize(viewport);
      expect(viewport.scrollTop).toBe(480);
      y -= 60;
      await revise();
      expect(viewport.scrollTop).toBe(420);
      y += 20;
      viewport.scrollTop += 20;
      await revise();
      expect(viewport.scrollTop).toBe(440);
    } finally {
      if (previous) Object.defineProperty(document, "elementFromPoint", previous);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  });
});

test("a small downward bounce does not take the reader back to the live tail", async () => {
  await withScrollHook(async (viewport, scroll, revise) => {
    scroll.userScrollTo(480);
    scroll.userScrollTo(490);
    scroll.grow(90);
    await revise();
    expect(viewport.scrollTop).toBe(490);
    scroll.userScrollTo(scroll.bottom());
    scroll.grow(40);
    await revise();
    expect(viewport.scrollTop).toBe(scroll.bottom());
  });
});

test("a horizontal gesture with slight vertical noise does not detach the stream", async () => {
  await withScrollHook(async (viewport, scroll, revise) => {
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaX: 65, deltaY: -1, bubbles: true }));
    scroll.grow(40);
    await revise();
    expect(viewport.scrollTop).toBe(scroll.bottom());
  });
});

test("selecting transcript text pauses streaming without hijacking other selections", async () => {
  await withScrollHook(async (viewport, scroll, revise) => {
    const selection = document.getSelection()!;
    const outside = document.body.appendChild(document.createElement("p"));
    outside.textContent = "outside";
    try {
      selection.selectAllChildren(outside);
      document.dispatchEvent(new Event("selectionchange"));
      scroll.grow(40);
      await revise();
      expect(viewport.scrollTop).toBe(scroll.bottom());
      const content = viewport.firstElementChild!;
      content.textContent = "copy this";
      selection.selectAllChildren(content);
      document.dispatchEvent(new Event("selectionchange"));
      const reading = viewport.scrollTop;
      scroll.grow(80);
      await revise();
      expect(viewport.scrollTop).toBe(reading);
    } finally {
      selection.removeAllRanges();
      outside.remove();
    }
  });
});

// The integration test moves beyond the threshold; these cases cover a small upward
// move and updates that arrive before the native movement or its scroll event.
test.each(["keyboard", "wheel", "queued scrollbar", "delivered scrollbar"] as const)(
  "%s input keeps the transcript detached during delayed updates",
  async (input) => {
    await withScrollHook(async (viewport, scroll, revise) => {
      viewport.focus();
      const tail = scroll.bottom();
      const readingTop = tail - 8;
      if (input === "keyboard" || input === "wheel") {
        const event =
          input === "keyboard"
            ? new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true })
            : new WheelEvent("wheel", { deltaY: -8, bubbles: true, cancelable: true });
        viewport.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        scroll.grow(5);
        TestResizeObserver.resize(viewport.firstElementChild!);
        await revise();
        expect(viewport.scrollTop).toBe(tail);
        viewport.scrollTop = readingTop;
      } else if (input === "delivered scrollbar") {
        scroll.userScrollTo(readingTop);
      } else {
        viewport.scrollTop = readingTop;
      }

      scroll.grow(5);
      await revise();
      expect(viewport.scrollTop).toBe(readingTop);
      viewport.dispatchEvent(new Event("scroll"));
      scroll.grow(80);
      TestResizeObserver.resize(viewport.firstElementChild!);
      expect(viewport.scrollTop).toBe(readingTop);
      expect(document.activeElement).toBe(viewport);
    });
  },
);

// The integration test covers End only when a layout clamp already put the reader at the tail.
test("unmodified End resumes from a detached offset before native scrolling", async () => {
  await withScrollHook(async (viewport, scroll, revise) => {
    viewport.focus();
    const readingTop = scroll.bottom() - 100;
    scroll.userScrollTo(readingTop);
    viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "End", shiftKey: true }));
    const canceledEnd = new KeyboardEvent("keydown", { key: "End", cancelable: true });
    canceledEnd.preventDefault();
    viewport.dispatchEvent(canceledEnd);
    scroll.grow(20);
    await revise();
    expect(viewport.scrollTop).toBe(readingTop);

    const end = new KeyboardEvent("keydown", { key: "End", cancelable: true });
    viewport.dispatchEvent(end);
    expect(end.defaultPrevented).toBe(false);
    scroll.grow(20);
    await revise();
    expect(viewport.scrollTop).toBe(scroll.bottom());
    expect(document.activeElement).toBe(viewport);
  });
});

// A visible resize is already covered, but hiding the viewport invalidates its scroll baseline.
test.each(["scroll first", "resize first"] as const)(
  "restoring a hidden transcript preserves following and detachment (%s)",
  async (order) => {
    await withScrollHook(async (viewport, scroll, revise) => {
      scroll.userScrollTo(300);
      scroll.resizeViewportBy(-200);
      TestResizeObserver.resize(viewport);
      scroll.grow(-250);
      scroll.resizeViewportBy(200);
      const restoredTop = scroll.bottom();
      expect(viewport.scrollTop).toBe(restoredTop);
      const dispatchScroll = () => viewport.dispatchEvent(new Event("scroll"));
      if (order === "scroll first") dispatchScroll();
      TestResizeObserver.resize(viewport);
      if (order === "resize first") dispatchScroll();
      scroll.grow(80);
      await revise();
      expect(viewport.scrollTop).toBe(restoredTop);

      scroll.userScrollTo(scroll.bottom());
      scroll.resizeViewportBy(-200);
      scroll.userScrollTo(0);
      TestResizeObserver.resize(viewport);
      scroll.grow(80);
      scroll.resizeViewportBy(200);
      if (order === "scroll first") dispatchScroll();
      TestResizeObserver.resize(viewport);
      if (order === "resize first") dispatchScroll();
      expect(viewport.scrollTop).toBe(scroll.bottom());
    });
  },
);

test("long histories mount the tail, prepend with an anchor and navigate by global turn index", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const resumeFollowing = { current: null };
  const finish = vi.fn();
  const rows = () => host.querySelectorAll("article");
  const render = (id: string, target?: number) => {
    const turns: ChatState["turns"] = Array.from({ length: 60 }, (_, i) => ({
      requestId: `${id}-${i}`,
      threadId: id,
      turnId: `${i}`,
      prompt: `question ${i}`,
      status: "completed",
      items: [],
      approvals: [],
      closedApprovalKeys: [],
    }));
    return act(async () =>
      root.render(
        <ChatTranscript
          turns={turns}
          historyStatus="ready"
          resumeFollowing={resumeFollowing}
          reveal={target === undefined ? undefined : { turnId: String(target), finish }}
        >
          {(start) =>
            turns.slice(start).map(({ requestId }, i) => (
              <article key={requestId} data-turn-index={start + i} tabIndex={-1}>
                {requestId}
              </article>
            ))
          }
        </ChatTranscript>,
      ),
    );
  };
  try {
    await render("first");
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toBe("first-58");
    const pane = host.querySelector<HTMLDivElement>(".chat-transcript")!;
    const geometry = scrollGeometry(pane);
    const anchor = rows()[0];
    vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, rows().length * 20 - pane.scrollTop, 100, 20),
    );
    geometry.userScrollTo(20);
    expect(rows()).toHaveLength(14);
    expect(rows()[12]).toBe(anchor);
    expect(pane.scrollTop).toBe(260);
    expect(host.querySelectorAll(".turn-nav [aria-label^='第 ']")).toHaveLength(60);
    act(() => host.querySelector<HTMLButtonElement>(".turn-nav [aria-label^='第 7 轮']")!.click());
    expect(host.querySelector('[data-turn-index="6"]')?.textContent).toBe("first-6");
    await render("second");
    expect(rows()).toHaveLength(2);
    geometry.resizeViewportBy(500);
    await render("short");
    expect(rows()).toHaveLength(12);
    await render("second", 1);
    expect(finish).toHaveBeenCalledWith(true);
    expect(document.activeElement?.textContent).toBe("second-1");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test("short first paint stays at the tail when history fills before a resize notification", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const history: ChatState["turns"] = Array.from({ length: 4 }, (_, i) => ({
    requestId: `saved-${i}`,
    threadId: "saved",
    turnId: String(i),
    prompt: `message ${i}`,
    status: "completed",
    items: [],
    approvals: [],
    closedApprovalKeys: [],
  }));
  const render = (turns: ChatState["turns"]) =>
    act(async () =>
      root.render(
        <ChatTranscript turns={turns} historyStatus="ready" resumeFollowing={{ current: null }}>
          {(start) =>
            turns.slice(start).map((row) => <article key={row.requestId}>{row.prompt}</article>)
          }
        </ChatTranscript>,
      ),
    );
  try {
    await render(history.slice(-1));
    const pane = host.querySelector<HTMLDivElement>(".chat-transcript")!;
    const rows = () => pane.querySelectorAll("article").length;
    Object.defineProperties(pane, {
      clientHeight: { value: 300 },
      scrollHeight: { get: () => Math.max(300, rows() * 120) },
    });
    await render(history);
    expect(rows()).toBe(4);
    expect(pane.scrollTop).toBe(180);
    TestResizeObserver.resize(pane);
    expect(pane.scrollTop).toBe(180);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
