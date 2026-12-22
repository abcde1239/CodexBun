// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { FileIndexResult } from "@shared/workspace/fileManagement";
import type { ProjectDirectory, ProjectFile } from "@shared/workspace/projectFiles";
import { ProjectFilesPanel } from "@renderer/features/files/components/ProjectFilesPanel";
import { getProjectDirectory, getProjectFile } from "@renderer/services/projectTools/files";
vi.mock("@renderer/services/projectTools/files", () => ({
  getProjectDirectory: vi.fn(),
  getProjectFile: vi.fn(),
}));
const rpc = vi.hoisted(() => ({
  getProjectFileEntry: vi.fn(),
  mutateProjectFile: vi.fn(),
  searchProjectIndex: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: rpc }),
}));
const directory = vi.mocked(getProjectDirectory);
const preview = vi.mocked(getProjectFile);
const sample: ProjectDirectory = {
  relativePath: "",
  truncated: false,
  entries: [
    { name: "资料", relativePath: "资料", kind: "directory" },
    { name: "甲.txt", relativePath: "甲.txt", kind: "file" },
    { name: "乙.txt", relativePath: "乙.txt", kind: "file" },
  ],
};
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  directory.mockResolvedValue(sample);
  element = document.body.appendChild(document.createElement("div"));
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});
const render = (workspacePath: string) =>
  act(async () => root.render(<ProjectFilesPanel workspacePath={workspacePath} />));
const click = (title: string) =>
  act(async () => element.querySelector<HTMLElement>(`button[title="${title}"]`)!.click());
async function toggleFolder() {
  const summary = element.querySelector<HTMLElement>(".project-files-list summary")!;
  const toggled = new Promise<void>((resolve) =>
    summary.parentElement!.addEventListener("toggle", () => resolve(), { once: true }),
  );
  await act(async () => {
    summary.click();
    await toggled;
  });
}
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("only reads opened folders and selected files; ignores superseded previews and renders text literally", async () => {
  const old = pending<ProjectFile>();
  preview
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ relativePath: "乙.txt", text: "<img src=x>中文" });
  await render("当前");
  expect(directory.mock.calls).toEqual([["当前", "", 0, false]]);
  expect(preview).not.toHaveBeenCalled();
  await click("甲.txt");
  await click("乙.txt");
  await act(async () => old.resolve({ relativePath: "甲.txt", text: "过期正文" }));
  expect(preview.mock.calls).toEqual([
    ["当前", "甲.txt"],
    ["当前", "乙.txt"],
  ]);
  expect(element.querySelector("pre")?.textContent).toBe("<img src=x>中文");
  expect(element.querySelector("img")).toBeNull();
  expect(element.textContent).not.toContain("过期正文");
  await click("乙.txt");
  expect(element.querySelector("pre")).toBeNull();
});
test("collapse and project switch invalidate pending directory successes and file failures", async () => {
  await render("旧项目");
  const first = pending<ProjectDirectory>();
  directory.mockReturnValueOnce(first.promise);
  await toggleFolder();
  expect(directory).toHaveBeenLastCalledWith("旧项目", "资料", 0, false);
  await toggleFolder();
  directory.mockResolvedValueOnce({
    relativePath: "资料",
    entries: [],
    truncated: true,
    nextCursor: 200,
  });
  await toggleFolder();
  await act(async () =>
    first.resolve({
      relativePath: "资料",
      entries: [{ name: "陈旧", kind: "file", relativePath: "资料/陈旧" }],
      truncated: false,
    }),
  );
  expect(element.textContent).not.toContain("陈旧");
  expect(element.textContent).toContain("加载更多目录条目");
  const file = pending<ProjectFile>();
  preview.mockReturnValueOnce(file.promise);
  await click("甲.txt");
  const rootRead = pending<ProjectDirectory>();
  directory.mockReturnValueOnce(rootRead.promise);
  await render("过渡项目");
  directory.mockResolvedValueOnce({ relativePath: "", entries: [], truncated: false });
  await render("新项目");
  await act(async () => {
    rootRead.resolve(sample);
    file.reject(new Error("旧错误"));
  });
  expect(element.textContent).toContain("没有可显示的条目");
  expect(element.textContent).not.toContain("甲.txt");
  expect(element.querySelector('[role="alert"]')).toBeNull();
});

test("reserves the directory and image slots, announces only a slow read, and releases the preview on failure", async () => {
  vi.useFakeTimers();
  try {
    const tree = pending<ProjectDirectory>();
    directory.mockReturnValueOnce(tree.promise);
    await render("当前");
    const rows = element.querySelector('[data-scene="tree"]');
    expect(rows?.querySelectorAll(".skeleton-row svg")).toHaveLength(3);
    expect(rows?.textContent).toBe("");
    await act(async () =>
      tree.resolve({
        ...sample,
        entries: [{ kind: "file", name: "地图.PNG", relativePath: "地图.PNG" }],
      }),
    );
    const image = pending<ProjectFile>();
    preview.mockReturnValueOnce(image.promise);
    await click("地图.PNG");
    const slot = element.querySelector('[data-scene="image"]');
    expect(slot?.querySelector(".skeleton-canvas")).not.toBeNull();
    expect(slot?.textContent).toBe("");
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(slot?.textContent).toBe("正在读取文件…");
    expect(element.textContent).not.toContain("正在读取目录…");
    expect(element.querySelector('button[title="地图.PNG"]')).not.toBeNull();
    await act(async () => image.reject(new Error()));
    expect(element.querySelector(".loading-skeleton")).toBeNull();
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("shows a selectable Office document without edit actions", async () => {
  directory.mockResolvedValue({
    ...sample,
    entries: [{ name: "甲.docx", relativePath: "甲.docx", kind: "file" }],
  });
  preview.mockResolvedValue({ relativePath: "甲.docx", documentText: "第一章" });
  await render("当前");
  await click("甲.docx");
  expect(element.querySelector('pre[aria-label="文档内容"]')?.textContent).toContain("第一章");
  expect(element.querySelector("textarea")).toBeNull();
  expect(element.textContent).not.toContain("保存");
});

function setField(control: HTMLInputElement | HTMLSelectElement, value: string) {
  const type = control instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(control, value);
  control.dispatchEvent(
    new Event(type === HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}

function submit(form: HTMLFormElement) {
  return act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

test("refreshes the file list after a late rename while preserving the newer file preview", async () => {
  const rename = pending<{ path: string }>();
  rpc.getProjectFileEntry.mockResolvedValue({ path: "甲.txt", revision: "A", size: 1 });
  rpc.mutateProjectFile.mockReturnValue(rename.promise);
  preview.mockImplementation(async (_workspace, relativePath) => ({
    relativePath,
    text: relativePath,
  }));
  await render("当前");
  await click("甲.txt");
  const form = element.querySelector<HTMLFormElement>(".file-operations form")!;
  await act(async () => setField(form.querySelector("select")!, "rename"));
  await act(async () => setField(form.querySelector("input")!, "改名.txt"));
  await submit(form);
  expect(rpc.mutateProjectFile).toHaveBeenCalledWith(
    {
      workspacePath: "当前",
      action: { kind: "rename", path: "甲.txt", revision: "A", destination: "改名.txt" },
    },
    expect.anything(),
  );
  await click("乙.txt");
  const newerPreview = element.querySelector("pre");
  expect(newerPreview?.textContent).toBe("乙.txt");
  await act(async () => rename.resolve({ path: "改名.txt" }));
  expect(element.querySelector("pre")).toBe(newerPreview);
  expect(directory).toHaveBeenLastCalledWith("当前", "", 0, true);
});

test("paginates the last successful file search after a new search fails", async () => {
  const first: FileIndexResult = {
    matches: [{ path: "甲.txt" }],
    total: 2,
    indexed: 2,
    excludedContents: 0,
    updatedAt: 1,
    nextCursor: 7,
  };
  rpc.searchProjectIndex
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new Error("搜索失败示例"))
    .mockResolvedValueOnce({ ...first, matches: [{ path: "乙.txt" }], nextCursor: undefined });
  await render("当前");
  await act(async () =>
    element.querySelector<HTMLButtonElement>('button[aria-label="搜索项目文件"]')!.click(),
  );
  const form = element.querySelector<HTMLFormElement>(".project-file-search form")!;
  const field = form.querySelector<HTMLInputElement>("input")!;
  await act(async () => setField(field, "甲"));
  await submit(form);
  await act(async () => setField(field, "新查询"));
  await submit(form);
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe(
    "搜索失败示例",
  );
  const more = [...element.querySelectorAll("button")].find(
    (button) => button.textContent === "更多搜索结果",
  );
  await act(async () => more!.click());
  expect(rpc.searchProjectIndex).toHaveBeenLastCalledWith(
    { workspacePath: "当前", query: "甲", contents: false, cursor: 7 },
    expect.anything(),
  );
  expect(element.querySelector(".project-file-search ul")?.textContent).toContain("甲.txt");
  expect(element.querySelector(".project-file-search ul")?.textContent).toContain("乙.txt");
});

test("keeps large text pages read-only and resets the cursor when changing files", async () => {
  const base = { relativePath: "甲.txt", pageCount: 2 };
  preview
    .mockResolvedValueOnce({ ...base, pageText: "one", page: 1 })
    .mockResolvedValueOnce({ ...base, pageText: "two", page: 2 })
    .mockResolvedValueOnce({ relativePath: "乙.txt", text: "small" });
  await render("当前");
  await click("甲.txt");
  const buttons = () =>
    element.querySelectorAll<HTMLButtonElement>(".document-reader-controls button");
  expect(buttons()[0].disabled).toBe(true);
  expect(element.querySelector("pre")?.textContent).toBe("one");
  await act(async () => buttons()[1].click());
  expect(preview).toHaveBeenLastCalledWith("当前", "甲.txt", undefined, 1);
  expect(element.querySelector("pre")?.textContent).toBe("two");
  expect(buttons()[1].disabled).toBe(true);
  expect(element.querySelector(".project-file-preview textarea")).toBeNull();
  await click("乙.txt");
  expect(preview).toHaveBeenLastCalledWith("当前", "乙.txt");
  expect(buttons()).toHaveLength(0);
});
