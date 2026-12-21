// @vitest-environment jsdom
import { act } from "react";
import { expect, test, vi } from "vite-plus/test";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { Notification } from "@renderer/features/app/components/Notification";

test("notices share a stack, pause on hover and focus, and clean up on close", async () => {
  vi.useFakeTimers();
  const { root, container } = createRendererRoot();
  const close = vi.fn();
  try {
    await act(async () =>
      root.render(
        <>
          <Notification duration={1000} onClose={close}>
            One
          </Notification>
          <Notification duration={0}>Two</Notification>
        </>,
      ),
    );
    expect(document.querySelectorAll(".app-notifications")).toHaveLength(1);
    const [first, second] = document.querySelectorAll<HTMLButtonElement>(
      ".app-notification button",
    );
    await act(async () => {
      vi.advanceTimersByTime(500);
      first.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
      first.focus();
      first.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
      first.blur();
    });
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(501);
    });
    expect(close).toHaveBeenCalledOnce();
    await act(async () => second.click());
    expect(document.querySelector(".app-notifications")).toBeNull();
  } finally {
    await removeRendererRoot(root, container);
    vi.useRealTimers();
  }
});
