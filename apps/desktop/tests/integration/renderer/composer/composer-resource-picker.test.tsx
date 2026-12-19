// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ComposerResourcePicker } from "@renderer/features/composer/components/resources/ComposerResourcePicker";
import { listComposerResources } from "@renderer/services/composer/composerResources";
import {
  composerSnapshotKey,
  composerSnapshots,
} from "@renderer/services/composer/composerSnapshots";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
vi.mock("@renderer/services/composer/composerResources", () => ({
  listComposerResources: vi.fn(),
}));
test("picker ignores late categories, recovers from errors and inserts a plain name only on explicit choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const modal = HTMLDialogElement.prototype;
  Object.defineProperties(modal, {
    showModal: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      },
    },
  });
  const list = vi.mocked(listComposerResources);
  const slow = Promise.withResolvers<{ names: string[]; partial: boolean }>();
  list
    .mockReturnValueOnce(slow.promise)
    .mockRejectedValueOnce(new Error("secret"))
    .mockResolvedValueOnce({ names: ["Calendar"], partial: false });
  const insert = vi.fn(),
    close = vi.fn();
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
  try {
    await act(async () =>
      root.render(
        <ComposerResourcePicker workspacePath="project" onInsertText={insert} onClose={close} />,
      ),
    );
    expect(list.mock.calls).toEqual([["project", "plugins"]]);
    expect(button("内置").getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).not.toContain("Windows Desktop");
    expect(host.textContent).not.toContain("Computer Use");
    await act(async () => button("应用").click());
    expect(host.textContent).toContain("无法读取");
    expect(host.textContent).not.toContain("secret");
    await act(async () => slow.resolve({ names: ["old skill"], partial: false }));
    expect(host.textContent).not.toContain("old skill");
    await act(async () => button("重试").click());
    expect(insert).not.toHaveBeenCalled();
    await act(async () => button("Calendar").click());
    expect(insert).toHaveBeenCalledExactlyOnceWith("Calendar");
    expect(close).toHaveBeenCalledOnce();
    const ref = {
      kind: "plugins" as const,
      name: "computer-use",
      handle: "opaque",
    };
    const notion = {
      kind: "plugins" as const,
      name: "notion",
      builtinPluginId: "notion@openai-curated" as const,
      handle: "notion-handle",
    };
    list.mockResolvedValue({
      names: ["documents", "computer-use", "notion"],
      references: [ref, notion],
      builtinPlugins: {
        "notion@openai-api-curated": "not-installed",
        "notion@openai-curated": "installed",
        "slack@openai-curated": "not-installed",
      },
      partial: true,
    });
    const add = vi.fn(() => true);
    await act(async () => button("技能").click());
    expect(list).toHaveBeenLastCalledWith("project", "skills");
    await act(async () =>
      root.render(
        <ComposerResourcePicker
          key="next"
          workspacePath="second"
          onInsertText={insert}
          onAddReference={add}
          onClose={close}
        />,
      ),
    );
    expect(host.querySelector('[aria-label="引用 Word 文档"]')).toBeNull();
    const wordRow = Array.from(host.querySelectorAll(".builtin-plugin-row")).find((row) =>
      row.textContent?.startsWith("Word 文档"),
    );
    expect(wordRow?.textContent).toContain("待确认");
    expect(wordRow?.querySelector("details")).toBeNull();
    expect(host.querySelectorAll('[aria-label="引用 Notion"]')).toHaveLength(1);
    expect(host.textContent).not.toContain("安装并启用");
    expect([...host.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
      "codex plugin add slack@openai-curated",
    ]);
    for (const name of ["Outlook 邮件", "Google 日历", "SharePoint", "Microsoft Teams"])
      expect(host.textContent).toContain(name);
    expect(host.textContent).not.toContain(ref.name);
    await act(async () => button("插件").click());
    await act(async () => button("引用插件 Computer-use").click());
    expect(add).toHaveBeenCalledExactlyOnceWith(ref);
    await act(async () =>
      root.render(
        <ComposerResourcePicker
          key="reopen"
          workspacePath="second"
          onInsertText={insert}
          onAddReference={add}
          onClose={close}
        />,
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="引用 Notion"]')!.click(),
    );
    expect(add).toHaveBeenLastCalledWith(notion);

    const warmSkill = { names: ["Warm skill"], partial: true };
    await composerSnapshots.read(composerSnapshotKey("second", "skills"), async () => warmSkill);
    const oldRead = Promise.withResolvers<typeof warmSkill>();
    const freshRead = Promise.withResolvers<typeof warmSkill>();
    list.mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(freshRead.promise);
    act(() => button("技能").click());
    expect(host.textContent).toContain("Warm skill");
    expect(host.textContent).toContain("仅显示部分条目");
    act(publishResourceChange);
    expect(host.textContent).not.toContain("Warm skill");
    expect(
      host.querySelector('[aria-label="正在读取资源"] [data-scene="resource-list"]'),
    ).toBeTruthy();
    await act(async () => oldRead.resolve(warmSkill));
    expect(host.textContent).not.toContain("Warm skill");
    await act(async () => freshRead.resolve({ names: ["Fresh skill"], partial: false }));
    expect(host.textContent).toContain("Fresh skill");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(modal, "showModal");
    Reflect.deleteProperty(modal, "close");
    vi.unstubAllGlobals();
    composerSnapshots.clear();
  }
});
