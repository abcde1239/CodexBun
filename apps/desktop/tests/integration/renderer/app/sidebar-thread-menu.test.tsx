// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { editWorkspaceThread, openInOfficialCodex } from "@renderer/services/workspaces/workspace";
import { SidebarThreadMenu } from "@renderer/features/app/components/menus/SidebarThreadMenu";
import { SidebarThreads } from "@renderer/features/app/components/sidebar/SidebarThreads";
import { pinKey } from "@renderer/features/app/hooks/useSidebarPins";
import * as platform from "@renderer/services/platform/electrobun";

vi.mock("@renderer/services/workspaces/workspace", () => ({
  editWorkspaceThread: vi.fn(),
  getProjectThreads: vi.fn(),
  openInOfficialCodex: vi.fn(),
}));

const path = "test-project";
const otherId = "0198eb48-8953-7f24-9acc-000000000005";
const bookmark = { path, threadId: "pinned", title: "置顶会话甲" };
const catalog = {
  threads: [
    { id: "selected", title: "当前会话" },
    { id: "active", title: "活动会话" },
    { id: "pinned", title: bookmark.title },
    { id: otherId, title: "其他会话" },
  ],
  activeThreadId: "active",
  archivedThreads: [],
} as WorkspaceThreads;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render({ active = true, locked = false, actionsLocked = false } = {}) {
  const onSelect = vi.fn();
  const toggle = vi.fn();
  act(() => {
    root.render(
      <SidebarThreads
        path={path}
        pins={{ pins: [bookmark], keys: new Set([pinKey(bookmark)]), toggle, saveError: false }}
        catalog={catalog}
        active={active}
        locked={locked}
        actionsLocked={actionsLocked}
        currentId="selected"
        error=""
        onSelect={onSelect}
        onRetry={vi.fn()}
      />,
    );
  });
  return { onSelect, toggle };
}

function button(selector: string, name: string) {
  const match = Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent) === name,
  );
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
}
const thread = (name: string) => button(".sidebar-item-link", name);
const more = (name: string) => button(".sidebar-thread-more", `更多会话操作：${name}`);
const item = (name: string) => button("[role=menuitem]", name);
const menu = () => document.querySelector<HTMLDivElement>("[role=menu]");

function key(target: EventTarget, value: string, shiftKey = false) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, shiftKey, bubbles: true, cancelable: true }),
    );
  });
}
function context(target: EventTarget, clientX = 0, clientY = 0) {
  act(() => {
    const event = new MouseEvent("contextmenu", {
      button: 2,
      clientX,
      clientY,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
}
function click(target: HTMLButtonElement) {
  act(() => target.click());
}

const hoverCard = () => document.querySelector<HTMLDivElement>("[role=tooltip]");

function pointer(
  target: Element,
  type: "pointerover" | "pointerout",
  relatedTarget: EventTarget | null = null,
) {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget }));
  });
}

// Catalog and routing tests alone cannot catch menu gestures activating a row or losing its focus.
describe("sidebar thread menu", () => {
  it("revokes the selected tool grant from the targeted thread without selecting it", async () => {
    const grant = { id: "grant-id", label: "windows-desktop · Clipboard · get" };
    const request = {
      listPluginGrants: vi.fn().mockResolvedValue([grant]),
      revokePluginGrant: vi.fn().mockResolvedValue(null),
    };
    vi.spyOn(platform, "getDesktopRpc").mockResolvedValue({ request } as unknown as Awaited<
      ReturnType<typeof platform.getDesktopRpc>
    >);
    const { onSelect } = render();
    await act(async () => context(thread("其他会话")));
    expect(request.listPluginGrants).toHaveBeenCalledWith({
      workspacePath: path,
      threadId: otherId,
    });
    click(item("会话插件授权"));
    await act(async () => click(item("撤销 " + grant.label)));
    expect(request.revokePluginGrant).toHaveBeenCalledWith({
      workspacePath: path,
      threadId: otherId,
      id: grant.id,
    });
    expect(onSelect).not.toHaveBeenCalled();
  });
  it("opens the same actions by row context click, Shift+F10 and ellipsis without selecting", () => {
    const { onSelect, toggle } = render();
    const rowButton = thread("其他会话");
    const trigger = more("其他会话");
    const menuWidth = 224;
    const menuHeight = 110;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches("[role=menu]") ? menuWidth : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.matches("[role=menu]") ? menuHeight : 0;
    });
    vi.spyOn(rowButton.closest("li")!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 32, 320, 28),
    );

    expect(trigger.textContent).toBe("");
    context(rowButton, 72, 96);
    expect(menu()?.style.left).toBe("72px");
    expect(menu()?.style.top).toBe("96px");
    expect(menu()?.getAttribute("aria-label")).toBe("会话操作：其他会话");
    expect(
      Array.from(
        menu()!.children,
        (node) => node.getAttribute("aria-label") ?? node.getAttribute("role"),
      ),
    ).toEqual([
      "重命名会话",
      "置顶会话",
      "标记为未读",
      "在新窗口中打开",
      "项目",
      "separator",
      "创建聊天分支",
      "separator",
      "复制",
      "separator",
      "归档会话",
      "永久删除",
    ]);
    expect(menu()?.querySelectorAll('button > svg[aria-hidden="true"]')).toHaveLength(9);
    expect(document.activeElement).toBe(item("重命名会话"));
    expect(menu()?.hasAttribute("data-keyboard-focus")).toBe(false);
    key(document.activeElement!, "End");
    expect(menu()?.hasAttribute("data-keyboard-focus")).toBe(true);
    expect(document.activeElement).toBe(item("永久删除"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("重命名会话"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("置顶会话"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("标记为未读"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("在新窗口中打开"));
    key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(item("项目"));
    key(document.activeElement!, "ArrowRight");
    expect(document.activeElement).toBe(item("复制项目路径"));
    key(document.activeElement!, "ArrowLeft");
    expect(document.activeElement).toBe(item("项目"));
    key(document.activeElement!, "Home");
    expect(document.activeElement).toBe(item("重命名会话"));
    key(document.activeElement!, "Escape");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(rowButton);

    const edgeX = (document.documentElement.clientWidth || window.innerWidth) - 10;
    const edgeY = (document.documentElement.clientHeight || window.innerHeight) - 10;
    context(rowButton, edgeX, edgeY);
    expect(menu()?.style.left).toBe(`${edgeX - menuWidth}px`);
    expect(menu()?.style.top).toBe(`${edgeY - menuHeight}px`);
    key(document.activeElement!, "Escape");

    key(rowButton, "F10", true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menu()?.style.left).toBe("120px");
    expect(menu()?.style.top).toBe("64px");
    expect(menu()?.hasAttribute("data-keyboard-focus")).toBe(true);
    expect(document.activeElement).toBe(item("重命名会话"));
    key(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(rowButton);

    act(() => {
      trigger.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
      );
    });
    expect(menu()?.style.left).toBe("120px");
    expect(menu()?.style.top).toBe("64px");
    expect(menu()?.hasAttribute("data-keyboard-focus")).toBe(false);
    key(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(trigger);
    click(trigger);
    expect(menu()?.hasAttribute("data-keyboard-focus")).toBe(true);
    click(item("置顶会话"));
    expect(toggle).toHaveBeenCalledWith({ path, threadId: otherId, title: "其他会话" });
    expect(document.activeElement).toBe(trigger);
    expect(onSelect).not.toHaveBeenCalled();
    expect(editWorkspaceThread).not.toHaveBeenCalled();
  });

  it("opens a modal for the target row, ignores IME confirmation and cancels without navigating", () => {
    const { onSelect } = render();
    const row = thread("其他会话");
    context(row);
    click(item("重命名会话"));
    const input = row
      .closest("li")!
      .querySelector<HTMLInputElement>('input[aria-label="聊天标题"]')!;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    expect(document.querySelector("dialog[open]")?.contains(input)).toBe(true);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "新标题",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
    });
    expect(input.isConnected).toBe(true);
    expect(hoverCard()).toBeNull();
    key(input, "Escape");
    expect(input.isConnected).toBe(false);
    expect(document.activeElement).toBe(row);
    expect(onSelect).not.toHaveBeenCalled();
    expect(editWorkspaceThread).not.toHaveBeenCalled();
  });

  it("dismisses on an outside pointer or sidebar scroll", () => {
    render();
    const trigger = more("其他会话");
    click(trigger);
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(menu()).toBeNull();
    click(trigger);
    act(() => {
      host.dispatchEvent(new Event("scroll"));
    });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  // Menu gesture coverage does not exercise preview dwell, portal travel, or focus preservation.
  it("previews a disabled row after dwell and stays visible when crossed into the card", () => {
    vi.useFakeTimers();
    const { onSelect } = render({ locked: true, actionsLocked: true });
    const link = thread("其他会话");
    const row = link.closest("li")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(24, 32, 240, 30));
    const originalFocus = document.activeElement;
    expect(link.disabled).toBe(true);
    expect(link.hasAttribute("title")).toBe(false);
    pointer(row, "pointerover");
    act(() => {
      vi.advanceTimersByTime(349);
    });
    expect(hoverCard()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });

    const card = hoverCard()!;
    expect(card.style.left).toBe("270px");
    expect(card.style.top).toBe("32px");
    expect(card.textContent).toBe(`其他会话${path}`);
    expect(card.querySelector('svg[aria-label="本机"]')).not.toBeNull();
    expect(card.querySelector("time")).toBeNull();
    expect(card.querySelector("button, a, [tabindex]")).toBeNull();
    expect(document.activeElement).toBe(originalFocus);

    pointer(row, "pointerout", card);
    expect(hoverCard()).toBe(card);
    pointer(card, "pointerout", row);
    expect(hoverCard()).toBe(card);
    pointer(row, "pointerout", card);
    pointer(card, "pointerout", document.body);
    expect(hoverCard()).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    expect(openInOfficialCodex).not.toHaveBeenCalled();
    expect(editWorkspaceThread).not.toHaveBeenCalled();
  });

  it("dismisses the keyboard or pointer preview without consuming navigation or menu gestures", () => {
    vi.useFakeTimers();
    const { onSelect } = render();
    const link = thread("其他会话");
    const row = link.closest("li")!;
    act(() => link.focus());
    expect(link.getAttribute("aria-describedby")).toBe(hoverCard()?.id);
    key(link, "Escape");
    expect(hoverCard()).toBeNull();
    expect(link.hasAttribute("aria-describedby")).toBe(false);
    expect(document.activeElement).toBe(link);

    function dwell() {
      pointer(row, "pointerover");
      act(() => {
        vi.advanceTimersByTime(350);
      });
      expect(hoverCard()).not.toBeNull();
    }
    dwell();
    act(() => {
      host.dispatchEvent(new Event("scroll"));
    });
    expect(hoverCard()).toBeNull();
    dwell();
    click(link);
    expect(hoverCard()).toBeNull();
    expect(onSelect).toHaveBeenCalledOnce();
    dwell();
    context(link);
    expect(hoverCard()).toBeNull();
    expect(menu()).not.toBeNull();
    expect(onSelect).toHaveBeenCalledOnce();

    key(document.activeElement!, "Escape");
    pointer(row, "pointerover");
    act(() => {
      host.dispatchEvent(new Event("scroll"));
    });
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(hoverCard()).toBeNull();
  });

  it("flips and clamps the preview and formats an explicitly supplied seconds timestamp", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T00:00:00Z"));
    const run = vi.fn();
    const updatedAt = Date.now() / 1_000 - 120;
    act(() => {
      root.render(
        <SidebarThreadMenu
          title="完整会话名称"
          items={[{ action: "archive", label: "归档会话", run }]}
          handoff={{ path: "D:\\work\\真实项目\\", threadId: otherId }}
          updatedAt={updatedAt}
        >
          <button type="button" className="sidebar-item-link" title="不应有原生提示">
            完整会话名称
          </button>
        </SidebarThreadMenu>,
      );
    });
    const link = thread("完整会话名称");
    const row = link.closest("li")!;
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
      new DOMRect(width - 130, height - 30, 120, 28),
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(180);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(54);
    act(() => link.focus());
    const card = hoverCard()!;
    expect(link.hasAttribute("title")).toBe(false);
    expect(card.dataset.side).toBe("left");
    expect(card.style.left).toBe(`${width - 316}px`);
    expect(card.style.top).toBe(`${height - 62}px`);
    expect(card.textContent).toBe("完整会话名称2分钟前真实项目");
    expect(card.querySelector("time")?.dateTime).toBe("2026-11-29T23:58:00.000Z");

    click(button(".sidebar-thread-archive", "归档会话"));
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(expect.any(Function));
    expect(hoverCard()).toBeNull();
    expect(editWorkspaceThread).not.toHaveBeenCalled();
  });

  it("allows idle current and remembered rows to enter confirmation but protects pins", () => {
    render();
    for (const name of ["当前会话", "活动会话"]) {
      click(more(name));
      click(item("归档会话"));
      expect(document.querySelector("dialog[open]")?.textContent).toContain(name);
      click(button("dialog button", "取消"));
    }
    for (const [name, reason] of [[bookmark.title, "请先取消置顶，再归档此会话。"]]) {
      const quickArchive = thread(name)
        .closest("li")!
        .querySelector<HTMLButtonElement>(".sidebar-thread-archive")!;
      expect(quickArchive.disabled).toBe(true);
      click(quickArchive);
      expect(document.querySelector("dialog[open]")).toBeNull();
      click(more(name));
      const archive = item("归档会话");
      expect(archive.getAttribute("aria-label")).toBe("归档会话");
      expect(archive.getAttribute("aria-disabled")).toBe("true");
      expect(document.getElementById(archive.getAttribute("aria-describedby")!)?.textContent).toBe(
        reason,
      );
      key(document.activeElement!, "End");
      expect(document.activeElement).toBe(archive);
      click(archive);
      expect(menu()).not.toBeNull();
      expect(document.querySelector("dialog[open]")).toBeNull();
      key(archive, "Escape");
    }
    expect(editWorkspaceThread).not.toHaveBeenCalled();
  });

  it("hands off the menu's thread once, reports failure, and can copy its ID without selecting", async () => {
    const { onSelect } = render();
    const trigger = more("其他会话");
    let rejectLaunch!: (error: Error) => void;
    vi.mocked(openInOfficialCodex).mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectLaunch = reject;
      }),
    );
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    click(trigger);
    click(item("项目"));
    click(item("在 Codex 中继续"));
    expect(document.activeElement).toBe(trigger);
    expect(openInOfficialCodex).toHaveBeenCalledWith(path, otherId);
    click(trigger);
    click(item("项目"));
    expect(item("在 Codex 中继续").getAttribute("aria-disabled")).toBe("true");
    click(item("在 Codex 中继续"));
    expect(openInOfficialCodex).toHaveBeenCalledTimes(1);
    key(document.activeElement!, "Escape");
    if (menu()) key(document.activeElement!, "Escape");
    await act(async () => rejectLaunch(new Error("无法打开官方程序")));
    expect(trigger.closest("li")?.querySelector('[role="alert"]')).toBeNull();
    const notice = () => document.querySelector(".app-notification > div")?.textContent;
    expect(notice()).toBe("无法打开官方程序");

    for (const expected of ["已复制会话 ID。", `无法写入剪贴板，请手动复制：${otherId}`]) {
      click(trigger);
      click(item("复制"));
      await act(async () => item("复制会话 ID").click());
      expect(notice()).toBe(expected);
      expect(document.activeElement).toBe(trigger);
    }
    expect(writeText.mock.calls).toEqual([[otherId], [otherId]]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("preserves disabled routing and local pinning while edits are locked or unsupported", () => {
    const locked = render({ locked: true, actionsLocked: true });
    const rowButton = thread("其他会话");
    expect(rowButton.disabled).toBe(true);
    const quickArchive = rowButton
      .closest("li")!
      .querySelector<HTMLButtonElement>(".sidebar-thread-archive")!;
    expect(quickArchive.disabled).toBe(true);
    click(quickArchive);
    expect(document.querySelector("dialog[open]")).toBeNull();
    click(rowButton);
    expect(locked.onSelect).not.toHaveBeenCalled();
    context(rowButton.closest("li")!);
    expect(menu()?.style.left).toBe("8px");
    expect(menu()?.style.top).toBe("8px");
    for (const name of ["重命名会话", "归档会话"]) {
      expect(item(name).getAttribute("aria-disabled")).toBe("true");
      click(item(name));
    }
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(item("置顶会话").hasAttribute("aria-disabled")).toBe(false);
    key(document.activeElement!, "Escape");
    expect(document.activeElement).toBe(more("其他会话"));

    const inactive = render({ active: false });
    click(more(bookmark.title));
    expect(item("归档会话").getAttribute("aria-disabled")).toBe("true");
    expect(item("重命名会话")).toBeTruthy();
    click(item("取消置顶"));
    expect(inactive.toggle).toHaveBeenCalledWith(bookmark);
    expect(inactive.onSelect).not.toHaveBeenCalled();
    expect(editWorkspaceThread).not.toHaveBeenCalled();
  });
});

it("keeps open menus, quick archive and confirmations in sync with navigation locks", () => {
  render();
  const quick = thread("活动会话")
    .closest("li")!
    .querySelector<HTMLButtonElement>(".sidebar-thread-archive")!;
  click(more("活动会话"));
  render({ actionsLocked: true });
  expect(quick.disabled).toBe(true);
  expect(item("归档会话").getAttribute("aria-disabled")).toBe("true");
  click(item("归档会话"));
  expect(document.querySelector("dialog[open]")).toBeNull();
  render();
  expect(quick.disabled).toBe(false);
  click(item("归档会话"));
  const confirm = document.querySelector<HTMLButtonElement>(
    "dialog[open] footer button:last-child",
  )!;
  render({ actionsLocked: true });
  expect(confirm.disabled).toBe(true);
  click(confirm);
  expect(editWorkspaceThread).not.toHaveBeenCalled();
  render();
  expect(confirm.disabled).toBe(false);
});

it("shares and releases the unread storage listener and refreshes cleared keys", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  render();
  const subscriptions = add.mock.calls.filter(([type]) => type === "storage");
  expect(subscriptions).toHaveLength(1);
  const k = "codexBun.unread." + JSON.stringify([path, "active"]);
  const row = thread("活动会话").closest("li")!;
  localStorage.setItem(k, "1");
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: k }));
  });
  expect(row.dataset.unread).toBe("true");
  expect(thread("当前会话").closest("li")!.dataset.unread).toBeUndefined();
  localStorage.removeItem(k);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
  });
  expect(row.dataset.unread).toBeUndefined();
  act(() => root.render(null));
  expect(remove).toHaveBeenCalledWith("storage", subscriptions[0]![1]);
});

it("does not overwrite a newer catalog or steal focus on a late archive response", async () => {
  const retry = vi.fn();
  const pins = { pins: [], keys: new Set<string>(), toggle: vi.fn(), saveError: false };
  const show = (source: WorkspaceThreads) =>
    act(() => {
      root.render(
        <SidebarThreads
          path={path}
          pins={pins}
          catalog={source}
          active
          locked={false}
          error=""
          onSelect={vi.fn()}
          onRetry={retry}
        />,
      );
    });
  let finish!: (result: WorkspaceThreads) => void;
  vi.mocked(editWorkspaceThread).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  show(catalog);
  click(more("活动会话"));
  click(item("归档会话"));
  click(document.querySelector<HTMLButtonElement>("dialog[open] footer button:last-child")!);
  expect(editWorkspaceThread).toHaveBeenCalledOnce();
  show({ ...catalog, threads: [...catalog.threads, { id: "next", title: "新目录会话" }] });
  const target = thread("新目录会话");
  target.focus();
  await act(async () => {
    finish({ ...catalog, threads: [] });
  });
  expect(target.isConnected).toBe(true);
  expect(document.activeElement).toBe(target);
  expect(retry).toHaveBeenCalledOnce();
});

it("defers large-list quick actions without dropping keyboard targets or lock checks", () => {
  const many = {
    ...catalog,
    threads: Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, title: `Row ${i}` })),
  };
  const show = (locked: boolean) =>
    act(() => {
      root.render(
        <SidebarThreads
          path={path}
          pins={{ pins: [], keys: new Set(), toggle: vi.fn(), saveError: false }}
          catalog={many}
          active
          locked={false}
          actionsLocked={locked}
          error=""
          onSelect={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
    });
  show(true);
  const row = thread("Row 99");
  expect(host.querySelectorAll(".sidebar-thread")).toHaveLength(100);
  expect(host.querySelectorAll(".sidebar-thread-archive")).toHaveLength(0);
  pointer(row, "pointerover");
  const archive = button(".sidebar-thread-archive", "归档会话");
  expect(archive.disabled).toBe(true);
  show(false);
  expect(archive.disabled).toBe(false);
  click(archive);
  expect(host.querySelector("dialog[open]")?.textContent).toContain("Row 99");
  click(button("dialog button", "取消"));
  pointer(row, "pointerout");
  expect(archive.isConnected).toBe(false);
  key(row, "F10", true);
  expect(item("归档会话").hasAttribute("aria-disabled")).toBe(false);
});
