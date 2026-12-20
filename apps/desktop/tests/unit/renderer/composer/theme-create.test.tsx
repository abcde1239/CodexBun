// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { UserMessage } from "@renderer/features/threads/components/messages/UserMessage";
import { ResourceNavigationProvider } from "@renderer/features/composer/resourceNavigation";
import { Composer } from "@renderer/features/composer/components/Composer";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import { editTextarea } from "../../../support/editTextarea";

let toolState = "enabled";
vi.mock("@renderer/services/composer/managedResources", () => ({
  listManagedResources: async () => ({
    entries: [{ description: "theme_create", state: toolState }],
  }),
}));

test("@theme-create respects tool availability and keeps normal chat submission", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const send = vi.fn();
  const computer = vi.fn();
  const theme = vi.fn();
  const selected = vi.fn();
  function Chat() {
    const [draft, setDraft] = useState("");
    return (
      <Composer
        themeToolEnabled
        workspacePath="project"
        draft={draft}
        pending={false}
        disabled={false}
        stopping={false}
        onEdit={setDraft}
        onSendComputer={computer}
        onSend={(_images, _options, _files, origin) => {
          selected(origin);
          send(draft);
          return true;
        }}
      />
    );
  }
  try {
    await act(async () =>
      root.render(
        <ResourceNavigationProvider onTheme={theme} onComputer={computer} onPlugin={vi.fn()}>
          <Chat />
        </ResourceNavigationProvider>,
      ),
    );
    const input = container.querySelector("textarea")!;
    await act(async () => {
      input.focus();
      editTextarea(input, "/");
    });
    const themeOption = () =>
      Array.from(container.querySelectorAll<HTMLElement>("[role=option]")).find((option) =>
        option.textContent?.includes("theme-create"),
      );
    expect(themeOption()).toBeUndefined();
    await act(async () => editTextarea(input, "@"));
    expect(themeOption()?.textContent).toContain("@theme-create");
    await act(async () => editTextarea(input, "请按图片 @ThEmE-cr"));
    await act(async () => themeOption()!.click());
    expect(input.value).toBe("请按图片 @theme-create ");
    const chip = () =>
      container.querySelector<HTMLButtonElement>('button[data-kind="theme-create"]');
    expect(chip()?.querySelector("svg")).toBeTruthy();
    await act(async () => chip()!.click());
    expect(theme).toHaveBeenCalledOnce();
    await act(async () => editTextarea(input, "请按图片 @theme-create 更浅"));
    expect(chip()).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(selected).toHaveBeenLastCalledWith({ themeTask: true });
    send.mockClear();
    await act(async () => editTextarea(input, "@th"));
    await act(async () => themeOption()!.click());
    await act(async () => editTextarea(input, "@theme-creat "));
    expect(chip()).toBeNull();
    await act(async () => editTextarea(input, "@主题"));
    expect(themeOption()?.getAttribute("aria-selected")).toBe("true");
    toolState = "disabled";
    await act(async () => publishResourceChange());
    expect(themeOption()).toBeUndefined();
    toolState = "enabled";
    await act(async () => publishResourceChange());
    expect(themeOption()).toBeDefined();
    for (const text of ["@theme-create", "@theme-create 侧栏透明度 30%", "再浅一点"]) {
      await act(async () => editTextarea(input, text));
      await act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
        );
      });
      expect(send).toHaveBeenLastCalledWith(text);
      expect(selected).toHaveBeenLastCalledWith(undefined);
      expect(container.querySelector("dialog[open]")).toBeNull();
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(computer).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <ResourceNavigationProvider onTheme={theme} onComputer={computer} onPlugin={vi.fn()}>
          <UserMessage messageKey="selected" themeTask text="请 @theme-create 调整" />
          <UserMessage messageKey="plain" text="@theme-create" />
        </ResourceNavigationProvider>,
      ),
    );
    expect(container.querySelectorAll('[data-kind="theme-create"]')).toHaveLength(1);
    await act(async () => chip()!.click());
    expect(theme).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
