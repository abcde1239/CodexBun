// @vitest-environment jsdom
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "@renderer/features/composer/components/Composer";
import { getProjectDirectory, getProjectFile } from "@renderer/services/projectTools/files";
import type { FileIndexResult } from "@shared/workspace/fileManagement";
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
vi.mock("@renderer/services/projectTools/files", async (original) => ({
  ...(await original<typeof import("@renderer/services/projectTools/files")>()),
  getProjectDirectory: vi.fn(),
  getProjectFile: vi.fn(),
}));
const { searchProjectIndex } = vi.hoisted(() => ({ searchProjectIndex: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", async (original) => ({
  ...(await original<typeof import("@renderer/services/platform/electrobun")>()),
  getDesktopRpc: async () => ({ request: { searchProjectIndex } }),
}));
let host: HTMLDivElement;
let root: Root;
const send = vi.fn();
const openProjectFile = vi.fn();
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
      projectFilesEnabled={catalogEnabled}
      draft={draft}
      onEdit={edit}
      onSend={send}
      onOpenProjectFile={openProjectFile}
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
const fileMarkers = () => [
  ...host.querySelectorAll<HTMLElement>('.composer-inline-mention[data-kind="file"]'),
];
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.useRealTimers();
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
    if (kind === "file") {
      expect(fileMarkers()).toHaveLength(1);
      await act(async () => fileMarkers()[0]!.click());
      expect(openProjectFile).toHaveBeenCalledExactlyOnceWith("docs/my file.md");
      expect(input.value).toBe(`前 ${path} 后`);
    } else {
      expect(fileMarkers()).toHaveLength(0);
    }
  },
);
async function typeMention(text: string, caret = text.length) {
  const field = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

async function suggestionKey(field: HTMLTextAreaElement, key: string) {
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const option = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (row) => row.querySelector("bdi")?.textContent === name,
  );

const runDebounce = () => act(async () => vi.runOnlyPendingTimersAsync());
const indexResults = (...paths: string[]): FileIndexResult => ({
  matches: paths.map((path) => ({ path })),
  total: paths.length,
  indexed: paths.length,
  excludedContents: 0,
  updatedAt: 0,
});
const composerSearch = (workspacePath: string, query: string) =>
  [{ workspacePath, query, contents: false, composer: true }, { maxRequestTime: 15_000 }] as const;

test("direct @ filename lookup debounces and inserts the quoted path in place without sending", async () => {
  vi.useFakeTimers();
  searchProjectIndex.mockResolvedValue(
    indexResults(
      "archives/my file.md",
      "docs/my file.md",
      ...Array.from({ length: 11 }, (_, i) => `other/my-${i}.md`),
    ),
  );
  await act(async () => root.render(<Editor catalogEnabled />));
  const input = await typeMention("前 ＠m 后", "前 ＠m".length);
  await typeMention("前 ＠my 后", "前 ＠my".length);
  expect(searchProjectIndex).not.toHaveBeenCalled();
  expect(host.querySelector(".composer-suggestions-status")).toBeNull();
  expect(host.querySelector('[role="status"].chat-sr-only')?.textContent).toContain("搜索项目文件");
  await suggestionKey(input, "Enter");
  expect(send).not.toHaveBeenCalled();
  await runDebounce();
  expect(searchProjectIndex).toHaveBeenCalledExactlyOnceWith(...composerSearch("registered", "my"));
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(12);
  expect(option("my file.md")?.textContent).toContain("archives/my file.md");
  await suggestionKey(input, "ArrowDown");
  expect(host.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain(
    "docs/my file.md",
  );
  await suggestionKey(input, "Enter");
  await runDebounce();
  expect(input.value).toBe('前 "docs/my file.md" 后');
  expect(input.selectionStart).toBe('前 "docs/my file.md"'.length);
  expect(document.activeElement).toBe(input);
  expect(getProjectDirectory).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  const [marker] = fileMarkers();
  expect(marker?.getAttribute("title")).toBe("docs/my file.md");
  await act(async () => marker!.focus());
  expect(document.activeElement).toBe(marker);
  await act(async () => {
    marker!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(openProjectFile).toHaveBeenCalledExactlyOnceWith("docs/my file.md");
  await typeMention('插入前缀 前 "docs/my file.md" 后');
  expect(fileMarkers()).toHaveLength(1);
  const start = input.value.indexOf('"docs');
  await act(async () => {
    input.setSelectionRange(start, start + '"docs/my file.md"'.length);
    input.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true }),
    );
    input.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }));
  });
  expect(fileMarkers()).toHaveLength(0);
  expect(input.value).toBe('插入前缀 前 "docs/my file.md" 后');
  await typeMention('"docs/my file.md"');
  expect(fileMarkers()).toHaveLength(0);
  await typeMention("@my");
  await runDebounce();
  await suggestionKey(input, "Enter");
  expect(fileMarkers()).toHaveLength(1);
  await act(async () => {
    input.setSelectionRange(0, input.value.length);
    input.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true }),
    );
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "");
    // Exercise the native target listener before React's delegated change listener.
    input.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward" }));
  });
  expect(input.value).toBe("");
  expect(fileMarkers()).toHaveLength(1);
  await act(async () => {
    input.dispatchEvent(
      new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true }),
    );
  });
  expect(input.value).toBe("");
  expect(fileMarkers()).toHaveLength(0);
  await typeMention("@my");
  await runDebounce();
  await suggestionKey(input, "Enter");
  expect(fileMarkers()).toHaveLength(1);
  await typeMention(`${input.value}old`);
  expect(fileMarkers()).toHaveLength(1);
  const pasted = input.value.replace(/old$/, "new");
  await act(async () => {
    input.setSelectionRange(0, input.value.length);
    input.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true }),
    );
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      pasted,
    );
    input.setSelectionRange(pasted.length, pasted.length);
    input.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }));
  });
  expect(input.value).toBe(pasted);
  expect(fileMarkers()).toHaveLength(0);
  await typeMention("@my");
  await runDebounce();
  await suggestionKey(input, "Enter");
  expect(fileMarkers()).toHaveLength(1);
  await act(async () => root.render(<Editor path="second" catalogEnabled />));
  expect(fileMarkers()).toHaveLength(0);
  await act(async () => root.render(<Editor catalogEnabled />));
  expect(fileMarkers()).toHaveLength(0);
});

test("@ path lookup coalesces waiting queries and ignores stale results across scope and dismissal", async () => {
  vi.useFakeTimers();
  const oldQuery = Promise.withResolvers<FileIndexResult>();
  const oldWorkspace = Promise.withResolvers<FileIndexResult>();
  const dismissed = Promise.withResolvers<FileIndexResult>();
  searchProjectIndex
    .mockReturnValueOnce(oldQuery.promise)
    .mockReturnValueOnce(oldWorkspace.promise)
    .mockResolvedValueOnce(indexResults("src/readme.md"))
    .mockReturnValueOnce(dismissed.promise);
  await act(async () => root.render(<Editor catalogEnabled />));
  const input = await typeMention("@old");
  await runDebounce();
  await typeMention("@obsolete");
  await runDebounce();
  await typeMention("@src\\read");
  await runDebounce();
  expect(searchProjectIndex).toHaveBeenCalledExactlyOnceWith(
    ...composerSearch("registered", "old"),
  );
  await act(async () => oldQuery.resolve(indexResults("old.md")));
  expect(searchProjectIndex).toHaveBeenNthCalledWith(
    2,
    ...composerSearch("registered", "src/read"),
  );
  expect(option("old.md")).toBeUndefined();
  await act(async () => root.render(<Editor path="second" catalogEnabled />));
  await runDebounce();
  expect(searchProjectIndex).toHaveBeenNthCalledWith(3, ...composerSearch("second", "src/read"));
  expect(option("readme.md")).toBeDefined();
  await act(async () => oldWorkspace.resolve(indexResults("src/read-old.md")));
  expect(option("read-old.md")).toBeUndefined();
  expect(option("readme.md")).toBeDefined();
  await typeMention("@dismiss");
  expect(option("readme.md")).toBeUndefined();
  await runDebounce();
  await typeMention("@waiting");
  await runDebounce();
  await suggestionKey(input, "Escape");
  await act(async () => dismissed.resolve(indexResults("dismiss.md")));
  expect(searchProjectIndex).toHaveBeenCalledTimes(4);
  expect(host.querySelector(".composer-suggestions-panel")).toBeNull();
  expect(input.value).toBe("@waiting");
  expect(send).not.toHaveBeenCalled();
});

test("file search failure does not replace or announce over a usable directory choice", async () => {
  vi.useFakeTimers();
  searchProjectIndex.mockRejectedValue(new Error("index error"));
  await act(async () => root.render(<Editor catalogEnabled />));
  await typeMention("@fi");
  await runDebounce();
  expect(searchProjectIndex).toHaveBeenCalledExactlyOnceWith(...composerSearch("registered", "fi"));
  expect(option("文件和文件夹")).toBeDefined();
  expect(
    host.querySelector('.composer-suggestions-status, [role="status"].chat-sr-only'),
  ).toBeNull();
});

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
