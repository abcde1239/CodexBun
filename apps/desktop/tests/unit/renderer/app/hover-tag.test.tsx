// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { HoverTagLayer } from "@renderer/features/layout/HoverTagLayer";

test("hover tags keep keyboard focus and existing descriptions, and yield to open controls", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  try {
    await act(async () =>
      root.render(
        <>
          <div data-control-shortcuts="off">
            <button
              aria-describedby="detail"
              data-hover-tag="选择推理强度"
              data-hover-focus-key="Alt+1"
            >
              模型
            </button>
          </div>
          <span id="detail">当前模型</span>
          <HoverTagLayer />
        </>,
      ),
    );
    const button = node.querySelector("button")!;
    const tip = document.querySelector<HTMLElement>(".hover-tag")!;
    button.focus();
    vi.runAllTimers();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("选择推理强度");
    expect(button.getAttribute("aria-describedby")).toBe(`detail ${tip.id}`);
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(tip.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-describedby")).toBe("detail");
    button.parentElement!.dataset.controlShortcuts = "on";
    button.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    vi.runAllTimers();
    expect(tip.textContent).toBe("选择推理强度Alt+1");
    button.setAttribute("aria-expanded", "true");
    await Promise.resolve();
    expect(tip.hidden).toBe(true);
    button.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    vi.runAllTimers();
    expect(tip.hidden).toBe(true);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
