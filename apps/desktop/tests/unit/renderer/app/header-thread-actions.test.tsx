// @vitest-environment jsdom
import { ThreadRemovalContext } from "@renderer/features/app/components/menus/SidebarThreadActions";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  HeaderThreadActions,
  type HeaderThreadActionsProps,
} from "@renderer/features/home/components/HeaderThreadActions";
import { useSidebarPins } from "@renderer/features/app/hooks/useSidebarPins";
import { editWorkspaceThread } from "@renderer/services/workspaces/workspace";
vi.mock("@renderer/services/workspaces/workspace", () => ({
  editWorkspaceThread: vi.fn(),
  openInOfficialCodex: vi.fn(),
}));
const props: HeaderThreadActionsProps = {
  workspace: { path: "A", name: "Alpha" },
  navigation: { activeThreadId: "one", threads: [{ id: "one", title: "First" }] },
  busy: false,
  projectNavigationLock: "",
  refresh: vi.fn(async () => {}),
};
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
function SidebarObserver() {
  const pins = useSidebarPins();
  return <output>{pins.pins.map((pin) => pin.title).join(",")}</output>;
}
function render(overrides: Partial<HeaderThreadActionsProps> = {}) {
  act(() =>
    root.render(
      <>
        <HeaderThreadActions {...props} {...overrides} />
        <SidebarObserver />
      </>,
    ),
  );
}
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
const trigger = () => button(".header-thread-actions button[aria-haspopup=menu]");
const item = (label: string) => button(`[role=menuitem][aria-label="${label}"]`);
function click(el: HTMLElement) {
  act(() => el.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom does not implement the native dialog methods.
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
  localStorage.clear();
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});
test("header pin is shared with the sidebar immediately; keyboard dismissal returns to the header", () => {
  render();
  click(trigger());
  expect(document.activeElement).toBe(item("重命名"));
  const archive = item("归档会话");
  expect(archive.getAttribute("aria-disabled")).not.toBe("true");
  click(item("置顶聊天"));
  expect(document.querySelector("output")?.textContent).toBe("First");
  expect(document.activeElement).toBe(trigger());
  click(trigger());
  expect(item("取消置顶")).toBeTruthy();
  act(() => {
    item("取消置顶").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(trigger());
  expect(editWorkspaceThread).not.toHaveBeenCalled();
});
test("rename commits the scoped id once, refreshes without navigating, and restores focus", async () => {
  render();
  click(trigger());
  click(item("重命名"));
  const input = document.querySelector<HTMLInputElement>('input[aria-label="聊天标题"]')!;
  expect(document.activeElement).toBe(input);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "Edited",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(editWorkspaceThread).mockResolvedValue(props.navigation!);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(editWorkspaceThread).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "A",
    threadId: "one",
    action: { kind: "rename", title: "Edited" },
  });
  expect(props.refresh).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger());
});
test("route change unmounts the old dialog; no actions for an unconfirmed thread or projectless session", () => {
  render();
  click(trigger());
  click(item("重命名"));
  render({
    navigation: { activeThreadId: "two", threads: [{ id: "two", title: "Second" }] },
    busy: true,
  });
  expect(document.querySelector(".thread-title-editor")).toBeNull();
  click(trigger());
  expect(item("重命名").getAttribute("aria-disabled")).toBe("true");
  render({ navigation: null });
  expect(trigger()).toBeNull();
  render({ workspace: { path: "A", name: "local", kind: "projectless" } });
  expect(trigger()).toBeNull();
  expect(editWorkspaceThread).not.toHaveBeenCalled();
});

test.each([true, false])(
  "only archives the current chat after the blank route is confirmed: %s",
  async (ok) => {
    const deselect = vi.fn(async () => ok);
    vi.mocked(editWorkspaceThread).mockResolvedValue({ activeThreadId: null, threads: [] });
    act(() =>
      root.render(
        <ThreadRemovalContext.Provider
          value={{ path: "A", selected: "one", deselect, reportError: vi.fn() }}
        >
          <HeaderThreadActions {...props} />
        </ThreadRemovalContext.Provider>,
      ),
    );
    click(trigger());
    click(item("归档会话"));
    expect(deselect).not.toHaveBeenCalled();
    await act(async () => button("dialog .confirm-primary").click());
    expect(deselect).toHaveBeenCalledOnce();
    expect(editWorkspaceThread).toHaveBeenCalledTimes(ok ? 1 : 0);
    if (!ok) expect(document.querySelector('dialog [role="alert"]')).toBeTruthy();
  },
);
