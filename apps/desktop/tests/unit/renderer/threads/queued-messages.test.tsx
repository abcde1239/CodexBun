// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { QueuedMessages } from "@renderer/features/threads/components/messages/QueuedMessages";
import type { QueuedDraft } from "@renderer/features/threads/state/chatState";

const first: QueuedDraft = {
  id: "first",
  origin: {
    workspacePath: "D:\\project",
    threadId: "thread",
    turnId: "turn",
    requestId: "request",
  },
  prompt: "第一行\n第二行",
  acknowledged: true,
  imageCount: 1,
  fileAttachments: [{ index: 0, name: "report.csv" }],
};
const second = { ...first, id: "second", prompt: "另一条消息" };
let container: HTMLDivElement;
let root: Root;
let onUpdate: ReturnType<typeof vi.fn<ComponentProps<typeof QueuedMessages>["onUpdate"]>>;
let onCancel: ReturnType<typeof vi.fn<ComponentProps<typeof QueuedMessages>["onCancel"]>>;

beforeEach(() => {
  ({ container, root } = createRendererRoot());
  onUpdate = vi.fn(async () => true);
  onCancel = vi.fn<ComponentProps<typeof QueuedMessages>["onCancel"]>();
});
afterEach(async () => {
  await removeRendererRoot(root, container);
  vi.unstubAllGlobals();
});

async function render(props: Partial<ComponentProps<typeof QueuedMessages>> = {}) {
  await act(async () =>
    root.render(
      <QueuedMessages
        entries={[first, second]}
        disabled={false}
        updatingId={null}
        canSend={() => false}
        onSend={() => {}}
        onCancel={onCancel}
        onUpdate={onUpdate}
        {...props}
      />,
    ),
  );
}
const button = (label: string, scope: ParentNode = container) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const row = () => container.querySelector("li")!;
const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]')!;
const editor = () => container.querySelector<HTMLTextAreaElement>("textarea")!;

async function click(target: HTMLElement) {
  await act(async () => target.click());
}
async function key(target: HTMLElement, key: string, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => target.dispatchEvent(event));
  return event;
}
async function edit(value: string) {
  await act(async () => editTextarea(editor(), value));
}

test("shows a count and collapses the list without losing a multiline preview or attachments", async () => {
  await render();
  const toggle = button("排队消息：2 条");
  const list = container.querySelector("ol")!;
  expect(toggle.getAttribute("aria-controls")).toBe(list.id);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).not.toContain("回合成功完成后");
  expect(row().textContent).toContain("1 张图片");
  expect(row().textContent).toContain("report.csv");

  const preview = row().querySelector<HTMLButtonElement>(".queue-prompt")!;
  expect(preview.getAttribute("aria-expanded")).toBe("false");
  await click(preview);
  expect(preview.getAttribute("aria-expanded")).toBe("true");
  await click(toggle);
  expect(list.hidden).toBe(true);
  await click(toggle);
  expect(list.hidden).toBe(false);
  expect(preview.getAttribute("aria-expanded")).toBe("true");
});

test("portals row actions, navigates with the keyboard and dismisses without stealing outside focus", async () => {
  await render();
  const more = button("更多队列操作", row());
  await click(more);
  expect(container.contains(menu())).toBe(false);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(button("编辑", menu()));
  await key(button("编辑", menu()), "ArrowDown");
  const up = button("上移", menu());
  expect(document.activeElement).toBe(up);
  expect(up.getAttribute("aria-disabled")).toBe("true");
  await click(up);
  expect(onUpdate).not.toHaveBeenCalled();
  await key(up, "Escape");
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(more);

  await click(more);
  expect(button("上移", menu()).querySelector("path")?.getAttribute("d")).toBeTruthy();
  expect(button("下移", menu()).querySelector("path")?.getAttribute("d")).toBeTruthy();
  // The browser delivers outside pointerdown and click as separate events.
  await act(async () => more.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  await act(async () => more.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  expect(menu()).toBeNull();
  expect(more.getAttribute("aria-expanded")).toBe("false");

  await click(more);
  await click(button("下移", menu()));
  expect(onUpdate).toHaveBeenCalledWith(first, { action: "down" });
  await click(more);
  const toggle = button("排队消息：2 条");
  await act(async () => {
    toggle.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    toggle.focus();
  });
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(toggle);
  await click(more);
  await click(button("取消排队", menu()));
  expect(onCancel).toHaveBeenCalledWith(first);
});

test("edits via the shortcut or menu, ignores IME Enter, keeps Shift+Enter and discards with Esc", async () => {
  await render();
  const shortcut = button("编辑", row());
  await click(shortcut);
  expect(document.activeElement).toBe(editor());
  expect(editor().value).toBe(first.prompt);
  await edit("中文\n换行");
  expect((await key(editor(), "Enter", { shiftKey: true })).defaultPrevented).toBe(false);
  await key(editor(), "Enter", { isComposing: true });
  await key(editor(), "Enter", { keyCode: 229 });
  expect(onUpdate).not.toHaveBeenCalled();
  await key(editor(), "Escape");
  expect(editor()).toBeNull();
  expect(document.activeElement).toBe(button("编辑", row()));

  await click(button("更多队列操作", row()));
  await click(button("编辑", menu()));
  expect(editor().value).toBe(first.prompt);
  await edit("修改\n下一行");
  expect((await key(editor(), "Enter")).defaultPrevented).toBe(true);
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith(first, { action: "edit", text: "修改\n下一行" });
  expect(editor()).toBeNull();
  expect(document.activeElement).toBe(button("更多队列操作", row()));
  expect(row().textContent).toContain("report.csv");
});

test("shows live references without exposing their handles or implying a paused row still has them", async () => {
  const entry: QueuedDraft = {
    ...first,
    imageCount: 0,
    fileAttachments: undefined,
    references: [{ kind: "skills", name: "review", handle: "local-reference" }],
  };
  await render({ entries: [entry] });
  expect(row().querySelector(".resource-mention")?.textContent).toMatch(/review/i);
  expect(row().outerHTML).not.toContain("local-reference");
  await render({ entries: [{ ...entry, abandoned: true }] });
  expect(row().querySelector(".resource-mention")).toBeNull();
});
