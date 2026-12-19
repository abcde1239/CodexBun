// @vitest-environment jsdom
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "@renderer/features/composer/components/Composer";
import { getProjectDirectory, getProjectFile } from "@renderer/services/projectTools/files";
import { ComposerAddMenu } from "@renderer/features/composer/components/controls/ComposerAddMenu";
import { listComposerResources } from "@renderer/services/composer/composerResources";
import {
  composerSnapshotKey,
  composerSnapshots,
} from "@renderer/services/composer/composerSnapshots";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
vi.mock("@renderer/services/composer/composerResources", () => ({
  listComposerResources: vi.fn(),
}));
import { getPlanModeAvailability } from "@renderer/services/conversations/planMode";
vi.mock("@renderer/services/conversations/planMode", () => ({ getPlanModeAvailability: vi.fn() }));
vi.mock("@renderer/services/projectTools/files", () => ({
  getProjectDirectory: vi.fn(),
  getProjectFile: vi.fn(),
}));
let host: HTMLDivElement;
let root: Root;
const send = vi.fn();
function Editor({
  catalogEnabled = false,
  path = "registered",
}: {
  catalogEnabled?: boolean;
  path?: string;
}) {
  const [draft, edit] = useState("前替换后");
  return (
    <Composer
      workspacePath={path}
      catalogEnabled={catalogEnabled}
      draft={draft}
      onEdit={edit}
      onSend={send}
      disabled={false}
      pending={false}
      stopping={false}
    />
  );
}
function button(prefix: string) {
  const match = [...host.querySelectorAll("button")].find((el) =>
    (el.getAttribute("aria-label") ?? el.textContent).startsWith(prefix),
  );
  if (!match) throw new Error(`Missing button: ${prefix}`);
  return match;
}
const click = async (label: string) => act(async () => button(label).click());
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  composerSnapshots.clear();
});
test.each([
  ["file", '"docs/my file.md"'],
  ["folder", '"docs/"'],
])(
  "inserts the selected %s at the editor selection without reading contents or sending",
  async (kind, path) => {
    vi.mocked(getProjectDirectory)
      .mockResolvedValueOnce({
        relativePath: "",
        entries: [{ name: "docs", relativePath: "docs", kind: "directory" }],
        truncated: false,
      })
      .mockResolvedValueOnce({
        relativePath: "docs",
        entries: [{ name: "my file.md", relativePath: "docs/my file.md", kind: "file" }],
        truncated: false,
      });
    await act(async () => root.render(<Editor />));
    const input = host.querySelector("textarea")!;
    input.setSelectionRange(1, 3);
    await click("添加文件等内容");
    expect(getProjectDirectory).not.toHaveBeenCalled();
    await click("文件和文件夹");
    await click("docs");
    await click(kind === "folder" ? "引用此文件夹" : "my file.md");
    expect(getProjectDirectory).toHaveBeenNthCalledWith(2, "registered", "docs");
    expect(getProjectFile).not.toHaveBeenCalled();
    expect(input.value).toBe(`前 ${path} 后`);
    expect(document.activeElement).toBe(input);
    expect(host.querySelector(".composer-add-panel")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  },
);
test("Escape restores focus and ignores a late directory response; no inert plugin entries", async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof getProjectDirectory>>>();
  vi.mocked(getProjectDirectory).mockReturnValue(pending.promise);
  await act(async () => root.render(<Editor />));
  await click("添加文件等内容");
  expect(host.querySelector(".composer-add-panel")?.textContent).not.toMatch(
    /插件|计划模式|目标|Code/,
  );
  await click("文件和文件夹");
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  await act(async () => pending.resolve({ relativePath: "", entries: [], truncated: false }));
  expect(document.activeElement).toBe(button("添加文件等内容"));
  expect(host.querySelector(".composer-add-panel")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
test("file and sketch actions close the panel and use the attachment gate", async () => {
  const triggerRef = { current: null };
  const onSketch = vi.fn(() => expect(host.querySelector(".composer-add-panel")).toBeNull());
  const onPickFiles = vi.fn(() => expect(host.querySelector(".composer-add-panel")).toBeNull());
  const render = (filePickerDisabled: boolean) =>
    act(async () =>
      root.render(
        <ComposerAddMenu
          triggerRef={triggerRef}
          workspacePath="registered"
          filePickerDisabled={filePickerDisabled}
          filePickerHint="PNG"
          disabled={false}
          onPickFiles={onPickFiles}
          onSketch={onSketch}
          onReference={vi.fn()}
        />,
      ),
    );
  await render(true);
  await click("添加文件等内容");
  expect(button("上传图片和文件").disabled).toBe(true);
  expect(button("绘图").disabled).toBe(true);
  expect(button("文件和文件夹").disabled).toBe(false);
  await render(false);
  await click("绘图");
  expect(onSketch).toHaveBeenCalledOnce();
  expect(host.querySelector(".composer-add-panel")).toBeNull();
  await click("添加文件等内容");
  await click("上传图片和文件");
  expect(onPickFiles).toHaveBeenCalledOnce();
  expect(host.querySelector(".composer-add-panel")).toBeNull();
});

test("Plan menu waits for capability discovery and selects next-send intent without submitting", async () => {
  const discovery = Promise.withResolvers<boolean>();
  vi.mocked(getPlanModeAvailability)
    .mockReturnValueOnce(discovery.promise)
    .mockResolvedValue(false);
  function EditorWithPlan() {
    const [selected, select] = useState(false);
    return (
      <Composer
        workspacePath="registered"
        draft="unchanged"
        onEdit={() => {}}
        onSend={send}
        disabled={false}
        pending={false}
        stopping={false}
        plan={{ selected, onToggle: () => select(!selected) }}
      />
    );
  }
  await act(async () => root.render(<EditorWithPlan />));
  const openSecondary = () =>
    act(async () => {
      button("添加文件等内容").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await click("添加文件等内容");
  expect(button("计划模式（下一条消息）").disabled).toBe(true);
  await act(async () => discovery.resolve(true));
  expect(button("计划模式（下一条消息）").disabled).toBe(false);
  await click("计划模式（下一条消息）");
  expect(document.activeElement).toBe(button("添加文件等内容"));
  expect(host.textContent).toContain("下条消息将请求计划模式。");
  expect(host.querySelector("textarea")?.value).toBe("unchanged");
  expect(send).not.toHaveBeenCalled();
  await openSecondary();
  expect(button("计划模式（下一条消息）").getAttribute("aria-pressed")).toBe("true");
  await click("计划模式（下一条消息）");
  await openSecondary();
  expect(button("计划模式（下一条消息）").disabled).toBe(true);
});

test("plugin discovery is lazy and a late response cannot populate the next project's menu", async () => {
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof listComposerResources>>>();
  const catalog = (name: string) => ({
    names: [name],
    references: [{ kind: "plugins" as const, name, handle: "handle-" + name }],
    partial: false,
  });
  vi.mocked(listComposerResources)
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce(catalog("Current"));
  await act(async () => root.render(<Editor catalogEnabled />));
  expect(listComposerResources).not.toHaveBeenCalled();
  await click("添加文件等内容");
  expect(listComposerResources).toHaveBeenCalledWith("registered", "plugins");
  await act(async () => root.render(<Editor path="second" catalogEnabled />));
  await click("添加文件等内容");
  await act(async () => slow.resolve(catalog("Old")));
  expect(host.querySelector(".composer-add-panel")?.textContent).not.toContain("Old");
  expect(button("Current").disabled).toBe(true);
  expect(button("Current").querySelector("svg")).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
});

test("opening Add commits warm plugin rows before the read settles and removes them on invalidation", async () => {
  const warm = {
    names: ["Warm"],
    references: [{ kind: "plugins" as const, name: "Warm", handle: "warm" }],
    partial: false,
  };
  await composerSnapshots.read(composerSnapshotKey("registered", "plugins"), async () => warm);
  const old = Promise.withResolvers<typeof warm>();
  const fresh = Promise.withResolvers<typeof warm>();
  vi.mocked(listComposerResources)
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);

  await act(async () => root.render(<Editor catalogEnabled />));
  act(() => button("添加文件等内容").click());
  expect(button("Warm")).toBeDefined();
  expect(host.textContent).not.toContain("正在读取插件");

  act(publishResourceChange);
  expect(host.textContent).not.toContain("Warm");
  const loading = host.querySelector('[role="status"][aria-label="正在读取插件"]');
  expect(loading?.querySelector('[data-scene="resource-list"]')).toBeTruthy();
  expect(loading?.querySelector(".skeleton-art")?.getAttribute("aria-hidden")).toBe("true");
  await act(async () => old.resolve(warm));
  expect(host.textContent).not.toContain("Warm");
  await act(async () => fresh.reject(new Error("directory unavailable")));
  expect(host.textContent).toContain("无法读取插件目录");
  expect(button("文件和文件夹")).toBeDefined();
});

test("opens context on demand, persists only pinning, and preserves projectless draft selection", async () => {
  const draw = (key: string) => act(async () => root.render(<Editor key={key} path="" />));
  const details = () => host.querySelector('[aria-label="上下文详情"]');
  const openMenu = () =>
    act(async () => {
      const add = button("添加文件等内容");
      add.focus();
      add.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  try {
    await draw("first");
    const input = host.querySelector("textarea")!;
    input.setSelectionRange(1, 3, "backward");
    expect(details()).toBeNull();
    await openMenu();
    await click("查看上下文详情");
    expect(details()?.textContent).toContain("尚未选择");
    expect(details()?.textContent).not.toContain("%");
    expect(document.activeElement).toBe(button("添加文件等内容"));
    expect(host.querySelector("textarea")).toBe(input);
    expect([
      input.value,
      input.selectionStart,
      input.selectionEnd,
      input.selectionDirection,
    ]).toEqual(["前替换后", 1, 3, "backward"]);
    await draw("temporary");
    expect(details()).toBeNull();
    await openMenu();
    await click("常显上下文详情");
    expect(details()).not.toBeNull();
    await draw("pinned");
    expect(details()).not.toBeNull();
    await openMenu();
    await click("恢复隐藏上下文详情");
    expect(details()).toBeNull();
    await draw("hidden");
    expect(details()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem("codexBun.composer.contextVisibility");
  }
});
