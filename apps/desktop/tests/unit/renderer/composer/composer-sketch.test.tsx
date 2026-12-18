// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ComposerSketch } from "@renderer/features/composer/components/attachments/ComposerSketch";

test("sketch cancellation discards ink and explicit attachment returns one local PNG", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const proto = HTMLDialogElement.prototype;
  const originalShow = Object.getOwnPropertyDescriptor(proto, "showModal");
  const originalClose = Object.getOwnPropertyDescriptor(proto, "close");
  Object.defineProperty(proto, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(proto, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
  const context = {
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((cb) => cb(new Blob(["local fixture"], { type: "image/png" })));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const add = vi.fn();
  const close = vi.fn();
  const button = (name: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent === name)!;
  const draw = async () => {
    const canvas = host.querySelector("canvas")!;
    await act(async () => {
      for (const key of [" ", "ArrowRight", " "])
        canvas.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  };
  try {
    await act(async () =>
      root.render(<ComposerSketch key="cancel" onAttach={add} onClose={close} />),
    );
    expect(button("添加到草稿").disabled).toBe(true);
    await draw();
    expect(button("添加到草稿").disabled).toBe(false);
    await act(async () => button("取消").click());
    expect(encode).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    await act(async () =>
      root.render(<ComposerSketch key="attach" onAttach={add} onClose={close} />),
    );
    await draw();
    await act(async () => button("撤销一笔").click());
    expect(button("添加到草稿").disabled).toBe(true);
    await draw();
    await act(async () => button("添加到草稿").click());
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[0]).toMatchObject({ name: "草图.png", type: "image/png" });
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    for (const [k, d] of [
      ["showModal", originalShow],
      ["close", originalClose],
    ] as const) {
      if (d) Object.defineProperty(proto, k, d);
      else Reflect.deleteProperty(proto, k);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
