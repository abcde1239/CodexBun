import { guardResourceDrags } from "@renderer/interactions/pointer/guardResourceDrags";
// @vitest-environment jsdom
import { act, createRef } from "react";
import { test, vi, expect } from "vite-plus/test";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { TextSelection } from "@renderer/interactions/selection/TextSelection";
import { selectionSnapshot } from "@renderer/interactions/selection/selectionSnapshot";

test("only one message can be quoted, native controls keep their menu, and hidden transcripts release their portals", async () => {
  const { root, container } = createRendererRoot();
  const viewport = createRef<HTMLDivElement>();
  const add = vi.fn(),
    side = vi.fn(),
    confirmLink = vi.fn();
  const show = (active = true) =>
    act(async () =>
      root.render(
        <div ref={viewport} tabIndex={0}>
          {active && <TextSelection viewport={viewport} actions={{ add, side, confirmLink }} />}
          <div className="chat-reply">
            <div className="message-markdown">
              <p>first</p>
              <button>file</button>
            </div>
          </div>
          <p className="chat-prompt">second</p>
        </div>,
      ),
    );
  const original = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 50, 120, 20);
  const selection = document.getSelection()!;
  try {
    await show();
    const [a, b] = container.querySelectorAll("p");
    selection.setBaseAndExtent(a.firstChild!, 0, b.firstChild!, 3);
    expect(selectionSnapshot(viewport.current!)).toBeUndefined();
    const event = (el: Element, type: string) =>
      act(async () => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      });
    const button = () => document.querySelector<HTMLButtonElement>(".selection-actions button");
    selection.selectAllChildren(a);
    await event(a, "mouseup");
    await act(async () => button()!.click());
    expect(add).toHaveBeenCalledExactlyOnceWith("> first\n\n");
    expect(side).not.toHaveBeenCalled();
    await event(container.querySelector("button")!, "contextmenu");
    expect(document.querySelector("[role=menu]")).toBeNull();
    selection.selectAllChildren(b);
    await event(b, "mouseup");
    expect(button()).not.toBeNull();
    await event(b, "contextmenu");
    expect(button()).toBeNull();
    expect(confirmLink).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[role=menuitem]")).toHaveLength(3);
    await act(async () => document.querySelector<HTMLButtonElement>("[role=menuitem]")!.click());
    expect(confirmLink).toHaveBeenCalledExactlyOnceWith({
      host: "www.google.com",
      url: "https://www.google.com/search?q=second",
    });
    selection.selectAllChildren(a);
    await event(a, "mouseup");
    await show(false);
    expect(button()).toBeNull();
  } finally {
    selection.removeAllRanges();
    if (original) Object.defineProperty(Range.prototype, "getBoundingClientRect", original);
    else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    await removeRendererRoot(root, container);
  }
});

test("dragging over a resource does not activate it or swallow a later keyboard or mouse click", () => {
  const pane = document.createElement("div");
  const link = pane.appendChild(document.createElement("button"));
  link.className = "markdown-web-link";
  const open = vi.fn();
  link.addEventListener("click", open);
  const stop = guardResourceDrags(pane);
  function pointer(type: string, x: number) {
    link.dispatchEvent(
      new PointerEvent(type, { pointerType: "mouse", isPrimary: true, clientX: x, bubbles: true }),
    );
  }
  function click() {
    link.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, clientX: 11 }));
  }
  pointer("pointerdown", 10);
  pointer("pointermove", 34);
  pointer("pointerup", 11);
  click();
  expect(open).not.toHaveBeenCalled();
  pointer("pointerdown", 10);
  pointer("pointerup", 11);
  click();
  pointer("pointerdown", 10);
  pointer("pointermove", 60);
  link.click();
  expect(open).toHaveBeenCalledTimes(2);
  stop();
});
