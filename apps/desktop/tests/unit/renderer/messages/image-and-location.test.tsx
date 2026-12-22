// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { MessageMarkdown } from "@renderer/features/messages/components/MessageMarkdown";
import { ImagePreviewDialog } from "@renderer/features/messages/components/ImagePreviewDialog";
import { localLocation } from "@shared/workspace/localLocation";
const reveal = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request: { revealLocalLocation: reveal } }),
}));
test("routes an external Chinese folder only on click, not through a project preview", async () => {
  const box = document.createElement("div");
  const root = createRoot(box);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    const open = vi.fn();
    await act(async () =>
      root.render(
        <MessageMarkdown
          workspacePath="D:/repo"
          text="[打开西瓜文件夹](C:/Desktop/%E8%A5%BF%E7%93%9C)"
          onOpenProjectFile={open}
        />,
      ),
    );
    const link = box.querySelector("button")!;
    expect(link.dataset.hoverTag).toBe("C:\\Desktop\\西瓜");
    expect(reveal).not.toHaveBeenCalled();
    await act(async () => link.click());
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ path: "C:\\Desktop\\西瓜" });
    expect(open).not.toHaveBeenCalled();
    reveal.mockRejectedValueOnce(new Error("missing"));
    await act(async () => link.click());
    expect(box.textContent).not.toContain("无法在资源管理器中定位");
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "无法在资源管理器中定位",
    );
    for (const path of [
      "//server/share",
      "C:/a/../b",
      "C:/a:stream",
      "C:/nul",
      "https://example.test",
    ])
      expect(localLocation(path)).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
test("starts fitted and switches between natural zoom and viewport fit", async () => {
  const root = createRoot(document.createElement("div"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const modal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value() {
      this.open = true;
    },
  });
  try {
    await act(async () =>
      root.render(<ImagePreviewDialog name="西瓜.jpg" src="test.jpg" onClose={() => {}} />),
    );
    const select = document.querySelector("dialog select") as HTMLSelectElement;
    const pane = document.querySelector(".image-lightbox-viewport") as HTMLElement;
    expect(select.value).toBe("fit");
    expect(document.activeElement).toBe(pane);
    const image = pane.querySelector("img")!;
    await act(async () => {
      image.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(select.value).toBe("100");
    await act(async () => {
      image.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(select.value).toBe("fit");
    for (const zoom of ["200", "100", "fit"]) {
      await act(async () => {
        select.value = zoom;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(pane.dataset.fit).toBe(String(zoom === "fit"));
      if (zoom !== "fit")
        expect(pane.querySelector("img")?.style.zoom).toBe(String(Number(zoom) / 100));
    }
  } finally {
    await act(async () => root.unmount());
    if (modal) Object.defineProperty(HTMLDialogElement.prototype, "showModal", modal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  }
});
