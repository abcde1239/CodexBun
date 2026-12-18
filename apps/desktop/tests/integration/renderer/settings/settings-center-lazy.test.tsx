// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { SettingsCenter } from "@renderer/features/settings/components/SettingsCenter";

const { requested, allowLoad, loaded } = vi.hoisted(() => ({
  requested: vi.fn(),
  loaded: Promise.withResolvers<void>(),
  allowLoad: Promise.withResolvers<void>(),
}));

vi.mock(import("@renderer/features/settings/components/SettingsPage"), async (importOriginal) => {
  requested();
  await allowLoad.promise;
  const page = await importOriginal();
  loaded.resolve();
  return page;
});

test("loads Settings only on open and stays dismissible while its module is pending", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onClose = vi.fn();

  function Fixture() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          打开设置
        </button>
        <SettingsCenter
          open={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
        />
      </>
    );
  }

  try {
    await act(async () => root.render(<Fixture />));
    await act(() => vi.dynamicImportSettled());
    expect(requested).not.toHaveBeenCalled();
    expect(container.querySelector(".settings-center")).toBeNull();
    const open = container.querySelector("button")!;

    await act(async () => open.click());
    await vi.waitFor(() => expect(requested).toHaveBeenCalledOnce());
    const loading = container.querySelector('[role="status"][aria-label="正在加载设置"]')!;
    expect(loading.querySelector('[data-scene="resource-list"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="关闭设置"]')).toBeNull();
    expect(document.activeElement).toBe(loading);
    await act(async () => {
      loading.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(container.querySelector(".settings-center")).toBeNull();

    await act(async () => open.click());
    await act(async () => {
      allowLoad.resolve();
      // Join the actual lazy import before flushing React, without overlapping act() polls.
      await loaded.promise;
      await vi.dynamicImportSettled();
    });
    const search = container.querySelector('input[type="search"]');
    expect(search).not.toBeNull();
    expect(document.activeElement).toBe(search);
    expect(container.querySelector(".settings-center h2")?.textContent).toBe("常规");
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(requested).toHaveBeenCalledOnce();
  } finally {
    allowLoad.resolve();
    await act(() => vi.dynamicImportSettled());
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
