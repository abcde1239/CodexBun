// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { expect, test, vi } from "vite-plus/test";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { Notification, useNotification } from "@renderer/features/app/components/Notification";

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

test("keeps modal notifications inside the dialog and separate from the page stack", async () => {
  const { root, container } = createRendererRoot();
  try {
    await act(async () =>
      root.render(
        <>
          <Notification>page</Notification>
          <dialog open>
            <Notification type="error">modal</Notification>
          </dialog>
        </>,
      ),
    );
    const dialog = container.querySelector("dialog")!;
    expect(dialog.querySelector('.app-notification [role="alert"]')?.textContent).toBe("modal");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      dialog.querySelector("button")!.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(dialog.querySelector(".app-notifications")).toBeNull();
    expect(document.querySelector(".app-notification")?.textContent).toBe("page");
  } finally {
    await removeRendererRoot(root, container);
  }
});

test("queues overflow in order and only times visible messages", async () => {
  vi.useFakeTimers();
  const { root, container } = createRendererRoot();
  const close = vi.fn();
  const visible = () =>
    Array.from(document.querySelectorAll(".app-notification"), (item) => item.textContent);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          {["A", "B", "C", "D", "E"].map((text) => (
            <Notification key={text} duration={text === "D" ? 1000 : 0} onClose={close}>
              {text}
            </Notification>
          ))}
        </StrictMode>,
      ),
    );
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(visible()).toEqual(["A", "B", "C"]);
    expect(close).not.toHaveBeenCalled();
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".app-notification button")!.click(),
    );
    expect(visible()).toEqual(["B", "C", "D"]);
    await act(async () => {
      vi.advanceTimersByTime(999);
    });
    expect(close).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(visible()).toEqual(["B", "C", "E"]);
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    await removeRendererRoot(root, container);
    vi.useRealTimers();
  }
});

test("merges identical errors per owner and hands off when the first source unmounts", async () => {
  const { root, container } = createRendererRoot();
  const gone = vi.fn(),
    second = vi.fn(),
    third = vi.fn(),
    modal = vi.fn();
  const render = (first: boolean) =>
    root.render(
      <>
        {first && (
          <Notification type="error" onClose={gone}>
            offline
          </Notification>
        )}
        <Notification type="error" onClose={second}>
          offline
        </Notification>
        <Notification type="error" onClose={third}>
          offline
        </Notification>
        <Notification type="warning">offline</Notification>
        <dialog open>
          <Notification type="error" onClose={modal}>
            offline
          </Notification>
        </dialog>
      </>,
    );
  try {
    await act(async () => render(true));
    expect(document.querySelectorAll(".app-notification")).toHaveLength(3);
    await act(async () => render(false));
    const button = document.querySelector<HTMLButtonElement>(
      'body > .app-notifications [data-type="error"] button',
    )!;
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      button.click();
    });
    expect(second).toHaveBeenCalledOnce();
    expect(third).toHaveBeenCalledOnce();
    expect(gone).not.toHaveBeenCalled();
    expect(modal).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".app-notification")).toHaveLength(2);
  } finally {
    await removeRendererRoot(root, container);
  }
});

test("action failures restart, dismiss without activating the owner and can recur", async () => {
  vi.useFakeTimers();
  const { root, container } = createRendererRoot();
  const activate = vi.fn();
  function Owner() {
    const [notice, notify] = useNotification();
    return (
      <>
        <button onClick={() => notify("Unavailable", "error", 1000)}>Try</button>
        <div onPointerDown={activate} onMouseDown={activate} onClick={activate}>
          {notice}
        </div>
      </>
    );
  }
  try {
    await act(async () => root.render(<Owner />));
    const send = () => act(async () => container.querySelector("button")!.click());
    const cards = () => document.querySelectorAll('.app-notification [role="alert"]');
    await send();
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    await send();
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(cards()).toHaveLength(1);
    await act(async () => {
      const close = document.querySelector<HTMLButtonElement>(".app-notification button")!;
      for (const type of ["pointerdown", "mousedown"])
        close.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      close.click();
    });
    expect(activate).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(0);
    await send();
    expect(cards()).toHaveLength(1);
    await act(async () => {
      vi.advanceTimersByTime(1001);
    });
    expect(cards()).toHaveLength(0);
  } finally {
    await removeRendererRoot(root, container);
    vi.useRealTimers();
  }
});
