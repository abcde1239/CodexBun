// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { TurnMessages } from "@renderer/features/threads/components/messages/TurnMessages";
import type { ChatState } from "@renderer/features/threads/state/chatState";
import { editTextarea } from "../../../support/editTextarea";

const { searchProjectIndex } = vi.hoisted(() => ({ searchProjectIndex: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", async (original) => ({
  ...(await original<typeof import("@renderer/services/platform/electrobun")>()),
  getDesktopRpc: async () => ({ request: { searchProjectIndex } }),
}));

type ChatTurn = ChatState["turns"][number];

const original = "原消息";
const reply = "原回复保留";
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let mounted: boolean;
let turnId: string;
let sequence = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  turnId = `turn-${++sequence}`;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  mounted = true;
});

afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  searchProjectIndex.mockReset();
  vi.unstubAllGlobals();
});

function render(
  editMessage?: (turnId: string, text: string) => Promise<boolean>,
  override?: Partial<ChatTurn>,
  scope?: { workspacePath: string; projectFilesEnabled?: boolean },
) {
  const turn: ChatTurn = {
    approvals: [],
    closedApprovalKeys: [],
    requestId: turnId,
    turnId,
    threadId: "fixture",
    prompt: original,
    editablePrompt: true,
    status: "completed",
    items: [{ kind: "reply", itemId: "reply", text: reply, final: true }],
    ...override,
  };
  return act(async () =>
    root.render(
      <div className="chat-turn">
        <TurnMessages turn={turn} editMessage={editMessage} {...scope} />
      </div>,
    ),
  );
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (node) => node.getAttribute("aria-label") === label || node.textContent === label,
  )!;
const field = () => host.querySelector("textarea")!;
const click = (label: string) => act(async () => button(label).click());
function key(key: string, init?: KeyboardEventInit) {
  return act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

test("copy uses the original text, edit preserves the reply, and Escape restores pencil focus", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const send = vi.fn(async () => true);
  await render(send);
  await click("复制消息");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(original);
  expect(button("编辑消息").dataset.hoverTag).toBe("编辑消息");
  await click("编辑消息");
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe(original);
  expect(field().selectionStart).toBe(original.length);
  expect(host.querySelector(".chat-prompt")).toBeNull();
  expect(host.textContent).toContain(reply);
  await act(async () => editTextarea(field(), "不发送"));
  await key("Escape");
  expect(host.querySelector(".chat-prompt")?.textContent).toBe(original);
  expect(document.activeElement).toBe(button("编辑消息"));
  expect(send).not.toHaveBeenCalled();
});

test("only eligible messages expose edit and IME keys never submit or cancel", async () => {
  const send = vi.fn(async () => true);
  await render();
  expect(button("编辑消息")).toBeUndefined();
  for (const turn of [
    { imageCount: 1 } satisfies Partial<ChatTurn>,
    { status: "pending" as const } satisfies Partial<ChatTurn>,
    { turnId: undefined } satisfies Partial<ChatTurn>,
    { editablePrompt: undefined } satisfies Partial<ChatTurn>,
  ]) {
    await render(send, turn);
    expect(button("编辑消息")).toBeUndefined();
  }
  await render(send);
  await click("编辑消息");
  await act(async () => editTextarea(field(), "   "));
  expect(button("发送").getAttribute("aria-disabled")).toBe("true");
  await click("发送");
  await act(async () => {
    editTextarea(field(), "编辑中");
    field().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  await key("Enter", { ctrlKey: true });
  await key("Escape");
  expect(field()).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  await act(async () => {
    field().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  await key("Enter", { ctrlKey: true, isComposing: true });
  expect(send).not.toHaveBeenCalled();
  await key("Enter");
  expect(send).not.toHaveBeenCalled();
  await key("Enter", { ctrlKey: true });
  expect(send).toHaveBeenCalledExactlyOnceWith(turnId, "编辑中");
});

test("a pending edit survives remount and false or rejection keeps the exact draft for retry", async () => {
  const first = Promise.withResolvers<boolean>();
  const send = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new Error("fixture rejection"))
    .mockResolvedValueOnce(true);
  await render(send);
  await click("编辑消息");
  await act(async () => editTextarea(field(), "  修改\n第二行  "));
  await click("发送");
  expect(field().readOnly).toBe(true);
  expect(button("取消").getAttribute("aria-disabled")).toBe("true");
  expect(host.textContent).toContain(reply);
  await click("发送中…");
  expect(send).toHaveBeenCalledTimes(1);

  await act(async () => root.unmount());
  mounted = false;
  root = createRoot(host);
  mounted = true;
  await render(send);
  expect(field().readOnly).toBe(true);
  expect(document.activeElement).not.toBe(field());

  await act(async () => first.resolve(false));
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "草稿已保留",
  );
  expect(field().value).toBe("  修改\n第二行  ");
  expect(field().readOnly).toBe(false);
  await click("发送");
  expect(field().value).toBe("  修改\n第二行  ");
  await click("发送");
  expect(send.mock.calls).toEqual(Array.from({ length: 3 }, () => [turnId, "  修改\n第二行  "]));
  expect(field()).toBeNull();
});

test("shows the actual turn start time and omits unavailable or invalid timestamps", async () => {
  const date = new Date(2026, 11, 5, 2, 9);
  await render(undefined, { startedAtMs: date.getTime() });
  const time = host.querySelector("time");
  expect(time?.dateTime).toBe(date.toISOString());
  expect(time?.textContent).toBe(
    new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date),
  );
  await render(undefined, { startedAtMs: NaN });
  expect(host.querySelector("time")).toBeNull();
  await render();
  expect(host.querySelector("time")).toBeNull();
});

vi.mock("@renderer/services/composer/composerResources", () => ({
  listComposerResources: async (_path: string, kind: string) => ({
    names: [],
    partial: false,
    references: kind === "plugins" ? [{ name: "documents", kind, handle: "selected-doc" }] : [],
  }),
}));
test("editing closes only the menu on Escape and resubmits an explicitly selected resource", async () => {
  const send = vi.fn(async () => true);
  await render(send);
  await click("编辑消息");
  await act(async () => editTextarea(field(), "/"));
  expect(host.querySelector('[role="listbox"]')?.textContent).toContain("选择技能");
  await key("Escape");
  expect(field().value).toBe("/");
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  await act(async () => {
    editTextarea(field(), "@doc" + original);
    field().setSelectionRange(4, 4);
    field().dispatchEvent(new Event("select", { bubbles: true }));
    document.dispatchEvent(new Event("selectionchange"));
  });
  await key("Enter");
  expect(field().value).toBe(original);
  expect(send).not.toHaveBeenCalled();
  await key("Enter", { ctrlKey: true });
  expect(send).toHaveBeenCalledWith(turnId, original, [
    expect.objectContaining({ handle: "selected-doc", draftOffset: 0 }),
  ]);
});

async function typeAt(text: string, caret: number) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field(),
      text,
    );
    field().setSelectionRange(caret, caret);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("editing a project message inserts a plain quoted path and shifts a following resource", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => true);
  searchProjectIndex
    .mockResolvedValueOnce({ matches: [] })
    .mockResolvedValueOnce({ matches: [{ path: "src/read me.md" }] });
  await render(send, undefined, { workspacePath: "registered", projectFilesEnabled: true });
  await click("编辑消息");
  await typeAt("看后 @doc 尾", "看后 @doc".length);
  await act(async () => vi.runOnlyPendingTimersAsync());
  await key("Enter");
  expect(field().value).toBe("看后  尾");
  await typeAt("🙂 @src/read 看后  尾", "🙂 @src/read".length);
  await act(async () => vi.runOnlyPendingTimersAsync());
  expect(searchProjectIndex).toHaveBeenLastCalledWith(
    { workspacePath: "registered", query: "src/read", contents: false, composer: true },
    { maxRequestTime: 15_000 },
  );
  expect(host.querySelector('[role="option"]')?.textContent).toContain("read me.md");
  await key("Enter");
  await act(async () => vi.runOnlyPendingTimersAsync());
  const expected = '🙂 "src/read me.md" 看后  尾';
  expect(field().value).toBe(expected);
  expect(field().selectionStart).toBe('🙂 "src/read me.md"'.length);
  expect(document.activeElement).toBe(field());
  expect(send).not.toHaveBeenCalled();
  await key("Enter", { ctrlKey: true });
  expect(send).toHaveBeenCalledExactlyOnceWith(turnId, expected, [
    expect.objectContaining({ handle: "selected-doc", draftOffset: expected.lastIndexOf(" 尾") }),
  ]);
});

test("projectless message edits never query project files", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => true);
  await render(send, undefined, { workspacePath: "local-chat:fixture" });
  await click("编辑消息");
  await typeAt("@src/read", "@src/read".length);
  await act(async () => vi.runOnlyPendingTimersAsync());
  expect(searchProjectIndex).not.toHaveBeenCalled();
  expect(host.querySelector('[role="option"]')).toBeNull();
  await key("Enter", { ctrlKey: true });
  expect(send).toHaveBeenCalledExactlyOnceWith(turnId, "@src/read");
});
