// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ToolDetail } from "@renderer/features/threads/components/activity/ToolDetail";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", async (original) => ({
  ...(await original<typeof import("@renderer/services/platform/electrobun")>()),
  getDesktopRpc: async () => ({ request: { getViewedImage: read } }),
}));

test("a closed image card releases its preview and a late read cannot replace another image", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const visible = new Map<Element, () => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private notify: (entries: { isIntersecting: boolean }[]) => void;
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        this.notify = notify;
      }
      observe(el: Element) {
        visible.set(el, () => this.notify([{ isIntersecting: true }]));
      }
      disconnect() {}
    },
  );
  const reveal = (id: number) =>
    act(async () => {
      const card = host.querySelectorAll("details")[id];
      expect(card.open).toBe(true);
      visible.get(card.querySelector(".viewed-image")!)!();
    });
  const owner = { workspacePath: "project", threadId: "thread", turnId: "turn" };
  const earlier = Promise.withResolvers<{ url: string }>();
  const current = "data:image/png;base64,Yg==";
  read
    .mockReturnValueOnce(earlier.promise)
    .mockResolvedValueOnce({ url: current })
    .mockRejectedValueOnce(new Error("gone"));
  const toggle = (id: string) =>
    act(async () => {
      const details = host.querySelectorAll("details")[id === "first" ? 0 : 1];
      const toggled = new Promise<void>((resolve) =>
        details.addEventListener("toggle", () => resolve(), { once: true }),
      );
      details.querySelector("summary")!.click();
      await toggled;
    });
  try {
    await act(async () =>
      root.render(
        <>
          {["first", "second"].map((id) => (
            <ToolDetail
              key={id}
              owner={owner}
              pending={false}
              item={{
                kind: "toolDetail",
                itemId: id,
                toolType: "imageView",
                title: "查看图片",
                text: `${id}.png`,
                status: "completed",
                final: true,
                imageReceipt: id,
              }}
            />
          ))}
        </>,
      ),
    );
    expect(read).not.toHaveBeenCalled();
    await reveal(0);
    await toggle("first");
    await reveal(1);
    expect(read).toHaveBeenLastCalledWith({
      ...owner,
      itemId: "second",
      path: "second.png",
      receipt: "second",
    });
    await act(async () => earlier.resolve({ url: "data:image/png;base64,YQ==" }));
    expect(host.querySelectorAll("img")).toHaveLength(1);
    expect(host.querySelector("img")?.src).toBe(current);
    await toggle("second");
    expect(host.querySelector("img")).toBeNull();
    await toggle("second");
    await reveal(1);
    expect(host.querySelector("[role=status]")?.textContent).toContain("无法预览");
    expect(host.querySelector("details[open] bdi")?.textContent).toBe("second.png");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
