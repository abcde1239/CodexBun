// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ProjectEditor } from "@renderer/features/workspaces/components/ProjectEditor";

const project = { name: "当前项目", path: "D:\\project", sourceDirectories: ["D:\\existing"] };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
        this.dispatchEvent(new Event("close"));
      },
    },
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

function render(renameOnly = false) {
  const actions = {
    pick: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
    save: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    remove: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  const onClose = vi.fn();
  act(() =>
    root.render(
      <ProjectEditor
        renameOnly={renameOnly}
        project={project}
        actions={actions}
        onClose={onClose}
      />,
    ),
  );
  return { ...actions, onClose };
}

function button(label: string) {
  const item = [...host.querySelectorAll("button")].find(
    (candidate) =>
      (candidate.getAttribute("aria-label") ?? candidate.textContent?.trim()) === label,
  );
  if (!item) throw new Error(`Button not found: ${label}`);
  return item;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

function rename(name: string) {
  const input = host.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps a picked folder and name as a draft when the editor is canceled", async () => {
  const actions = render();
  expect(document.activeElement).toBe(host.querySelector("input"));
  expect(host.querySelector(".project-editor-primary")?.textContent).toBe("主要");
  await click("添加文件夹");
  expect(host.querySelectorAll("li")).toHaveLength(2);
  actions.pick.mockResolvedValueOnce("D:\\extra");
  await click("添加文件夹");
  expect(actions.pick).toHaveBeenCalledWith(project.path);
  expect(host.querySelectorAll("li")).toHaveLength(3);
  rename("草稿名");
  await click("取消");
  expect(host.querySelector("dialog")?.open).toBe(false);
  expect(actions.save).not.toHaveBeenCalled();
  expect(actions.remove).not.toHaveBeenCalled();
});

it("keeps edits after a failed save and retries the same values", async () => {
  const actions = render();
  actions.save.mockRejectedValueOnce(new Error("保存失败"));
  await click("移除文件夹：D:\\existing");
  rename(" 修改后的名称 ");
  await click("保存");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("保存失败");
  expect(host.querySelector("dialog")?.open).toBe(true);
  await click("保存");
  expect(actions.save).toHaveBeenNthCalledWith(1, project.path, "修改后的名称", []);
  expect(actions.save).toHaveBeenNthCalledWith(2, project.path, "修改后的名称", []);
  expect(host.querySelector("dialog")?.open).toBe(false);
});

it("requires separate confirmation before removing the local project", async () => {
  const actions = render();
  await click("移除本地项目");
  expect(document.activeElement).toBe(button("保留项目"));
  await click("保留项目");
  expect(actions.remove).not.toHaveBeenCalled();
  await click("移除本地项目");
  await click("确认移除");
  expect(actions.remove).toHaveBeenCalledExactlyOnceWith(project.path);
  expect(host.querySelector("dialog")?.open).toBe(false);
});

it("renames without changing source folders or exposing removal", async () => {
  const actions = render(true);
  expect(host.querySelector("h1")?.textContent).toBe("重命名项目");
  expect(host.querySelector(".project-editor-danger")).toBeNull();
  expect(button("保存").disabled).toBe(true);
  rename("新名称");
  await click("保存");
  expect(actions.save).toHaveBeenCalledWith(project.path, "新名称", project.sourceDirectories);
});
