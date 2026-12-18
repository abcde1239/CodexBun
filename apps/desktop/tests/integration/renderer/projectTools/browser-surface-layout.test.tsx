// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { useBrowserSurfaceLayout } from "@renderer/features/projectTools/hooks/useBrowserSurfaceLayout";
import { sendBrowserTab } from "@renderer/services/projectTools/browserTab";

vi.mock("@renderer/services/projectTools/browserTab", () => ({ sendBrowserTab: vi.fn() }));

test("observer events cannot skip the backoff or exceed one retry for the same browser frame", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resize!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const select = document.querySelector.bind(document);
  const selectAll = document.querySelectorAll.bind(document);
  vi.spyOn(document, "querySelector").mockImplementation((selector) =>
    select(selector.replace("dialog:modal", "dialog[open]")),
  );
  vi.spyOn(document, "querySelectorAll").mockImplementation((selector) =>
    selectAll(selector.replace(":popover-open", "[popover][open]")),
  );
  if (!document.elementFromPoint) {
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
  }
  vi.spyOn(document, "elementFromPoint").mockImplementation(() => container.firstElementChild);
  let width = 400;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(10, 10, width, 240),
  );
  const rpc = vi.mocked(sendBrowserTab).mockRejectedValue(new Error("layout unavailable"));
  function Surface() {
    const ref = useRef<HTMLDivElement>(null);
    const failed = useBrowserSurfaceLayout(ref, "session", true);
    return <div ref={ref} aria-label={failed ? "unavailable" : "ready"} />;
  }
  const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  try {
    await act(async () => root.render(<Surface />));
    expect(rpc).toHaveBeenCalledExactlyOnceWith({
      key: "session",
      action: "layout",
      frame: { x: 10, y: 10, width, height: 240 },
    });
    resize();
    await tick(249);
    expect(rpc).toHaveBeenCalledTimes(1);
    await tick(32);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
    resize();
    await tick(500);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(container.firstElementChild?.getAttribute("aria-label")).toBe("unavailable");
    width = 440;
    resize();
    await tick(32);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenLastCalledWith({
      key: "session",
      action: "layout",
      frame: { x: 10, y: 10, width, height: 240 },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
