// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ArchivedStorageSettings } from "@renderer/features/settings/components/storage/ArchivedStorageSettings";
const manage = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { manageArchivedStorage: manage } }),
}));

test("session selection can be narrowed; impact confirmation names only chosen files and expires on stale approval", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find((el) => el.textContent === name)!;
  const click = (el: HTMLElement) => act(async () => el.click());
  const onDisposed = vi.fn();
  const dialogPrototype = HTMLDialogElement.prototype;
  const descriptors = Object.getOwnPropertyDescriptors(dialogPrototype);
  Object.defineProperties(dialogPrototype, {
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
  manage
    .mockResolvedValueOnce({
      status: "preview",
      version: "abc",
      partial: false,
      files: [
        {
          directory: "chat-aaa111",
          title: "First",
          key: "a",
          name: "outputs/report.docx",
          bytes: 100,
        },
        { directory: "chat-aaa111", title: "First", key: "b", name: "summary.txt", bytes: 30 },
        { directory: "chat-bbb111", title: "Second", key: "c", name: "other.txt", bytes: 20 },
      ],
    })
    .mockResolvedValueOnce({ status: "changed" });
  try {
    await act(async () =>
      root.render(<ArchivedStorageSettings formatSize={(n) => n + " B"} onDisposed={onDisposed} />),
    );
    await click(button("检查归档工作文件"));
    expect(button("预览所选文件的删除影响").disabled).toBe(true);
    const first = container.querySelector("fieldset")!;
    const [all, , b] = first.querySelectorAll<HTMLInputElement>("input");
    await click(all!);
    await click(b!);
    expect(all!.indeterminate).toBe(true);
    await click(button("预览所选文件的删除影响"));
    const dialog = container.querySelector("dialog")!;
    expect(dialog.textContent).toContain("outputs/report.docx");
    expect(dialog.textContent).toContain("100 B");
    expect(dialog.textContent).not.toContain("summary.txt");
    expect(document.activeElement).toBe(button("取消"));
    await click(button("取消"));
    expect(manage).toHaveBeenCalledTimes(1);
    await click(button("预览所选文件的删除影响"));
    await click(button("永久删除所选文件"));
    expect(manage.mock.calls[1]![0]).toEqual({ action: "dispose", version: "abc", keys: ["a"] });
    expect(container.textContent).toContain("预览已失效");
    expect(container.querySelector("fieldset")).toBeNull();
    expect(onDisposed).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    for (const key of ["showModal", "close"] as const) {
      if (descriptors[key]) Object.defineProperty(dialogPrototype, key, descriptors[key]);
      else Reflect.deleteProperty(dialogPrototype, key);
    }
    vi.unstubAllGlobals();
  }
});
