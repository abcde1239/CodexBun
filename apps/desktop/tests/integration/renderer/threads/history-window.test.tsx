// @vitest-environment jsdom
import { act, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vite-plus/test";
import { ChatTranscript } from "@renderer/features/threads/components/ChatTranscript";
import { DeferredOutput } from "@renderer/features/threads/components/activity/DeferredOutput";
import { initialChatState, chatReducer } from "@renderer/features/threads/state/chatState";
const { earlier, output } = vi.hoisted(() => ({ earlier: vi.fn(), output: vi.fn() }));
vi.mock("@renderer/services/conversations/conversation", () => ({ getEarlierHistory: earlier }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { getHistoryOutput: output } }),
}));
const turn = (turnId: string) => ({
  threadId: "a",
  turnId,
  prompt: turnId,
  events: [],
  status: "completed" as const,
});
it("fills the initial page once, then fetches earlier turns only on demand and loads large output only after disclosure", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const initial = chatReducer(initialChatState("root"), {
    type: "historyLoaded",
    attempt: 0,
    workspacePath: "root",
    turns: [{ ...turn("4"), historyBefore: "tail" }],
  });
  earlier
    .mockResolvedValueOnce([{ ...turn("1"), historyBefore: "first" }, turn("2"), turn("3")])
    .mockResolvedValueOnce([turn("0")]);
  const source = { threadId: "a", workspacePath: "root", ticket: "stored" };
  output.mockResolvedValue("details");
  function Transcript() {
    const [state, dispatch] = useReducer(chatReducer, initial);
    return (
      <>
        <ChatTranscript
          workspacePath="root"
          dispatch={dispatch}
          historyStatus="ready"
          resumeFollowing={{ current: null }}
          turns={state.turns}
        >
          {(start) =>
            state.turns.slice(start).map((row, i) => (
              <article key={row.requestId} data-turn-index={i}>
                {row.prompt}
              </article>
            ))
          }
        </ChatTranscript>
        <details>
          <summary>log</summary>
          <DeferredOutput source={source} label="output" />
        </details>
      </>
    );
  }
  try {
    await act(async () => root.render(<Transcript />));
    const pane = host.querySelector(".chat-transcript")!;
    expect(pane.hasAttribute("data-paged-history")).toBe(true);
    expect(earlier).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(101));
    expect(earlier).toHaveBeenCalledExactlyOnceWith("root", "a", "tail", 3);
    expect(host.querySelectorAll("article")).toHaveLength(4);
    await act(async () => host.querySelector<HTMLButtonElement>(".transcript-older")!.click());
    expect(earlier).toHaveBeenLastCalledWith("root", "a", "first", 4);
    expect([...host.querySelectorAll("article")].map((row) => row.textContent)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
    ]);
    expect(host.querySelector(".transcript-older")).toBeNull();
    expect(pane.hasAttribute("data-paged-history")).toBe(true);
    expect(output).not.toHaveBeenCalled();
    const details = host.querySelector("details")!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(output).toHaveBeenCalledExactlyOnceWith(source);
    expect(host.querySelector("pre")?.textContent).toBe("details");
    await act(async () =>
      root.render(
        <ChatTranscript
          turns={[{ ...initial.turns[0], threadId: "short", historyBefore: undefined }]}
          resumeFollowing={{ current: null }}
        >
          <article>short</article>
        </ChatTranscript>,
      ),
    );
    expect(host.querySelector(".chat-transcript")!.hasAttribute("data-paged-history")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
