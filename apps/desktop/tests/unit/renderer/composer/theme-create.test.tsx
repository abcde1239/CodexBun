// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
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
        onSend={() => {
          send(draft);
          return true;
        }}
      />
    );
  }
  try {
    await act(async () => root.render(<Chat />));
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
    expect(send).not.toHaveBeenCalled();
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
      expect(container.querySelector("dialog[open]")).toBeNull();
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(computer).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
