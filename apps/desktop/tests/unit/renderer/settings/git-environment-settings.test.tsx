// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, test, expect, vi } from "vite-plus/test";
import { GitBranchPrefixSetting } from "@renderer/features/settings/components/git/GitBranchPrefixSetting";
import { GitSettings } from "@renderer/features/settings/components/git/GitSettings";
import { RepositoryActions } from "@renderer/features/git/components/RepositoryActions";
import { ProjectEnvironmentSettings } from "@renderer/features/settings/components/projects/ProjectEnvironmentSettings";
import type { LocalPreparation } from "@shared/git/localChatWorktree";
const { preview, action } = vi.hoisted(() => ({ preview: vi.fn(), action: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({
    request: {
      listProjectEnvironmentFiles: async () => ({
        names: ["environment.toml", "team.toml"],
        truncated: false,
      }),
      previewEnvironmentFile: preview,
      startRepositoryAction: action,
      getProjectEnvironment: async () => ({
        revision: "empty",
        actions: [],
        shell: "powershell",
        editor: "code",
      }),
      getRepositoryState: async () => ({
        branch: "main",
        branches: ["main", "release"],
        remotes: [],
      }),
    },
  }),
}));
let root: ReturnType<typeof createRoot>, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function enter(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function findButton(text: string, scope: ParentNode = container) {
  return [...scope.querySelectorAll("button")].find((button) => button.textContent === text);
}
async function click(text: string, scope: ParentNode = container) {
  const button = findButton(text, scope);
  expect(button).toBeDefined();
  await act(async () => {
    button!.focus();
    button!.click();
  });
}
async function updateFromAnotherWindow(key: string, value: string) {
  await act(async () => {
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  });
}
test("the Git preference shows and hides the lease push action without starting it", async () => {
  await act(async () =>
    root.render(
      <>
        <GitSettings />
        <RepositoryActions workspacePath="repo" />
      </>,
    ),
  );
  const toggle = [...container.querySelectorAll("label")]
    .find((label) => label.textContent.includes("显示租约推送"))!
    .querySelector("input")!;
  const visible = () =>
    [...container.querySelectorAll("button")].some((button) => button.textContent === "租约推送");
  expect(toggle.checked).toBe(false);
  expect(visible()).toBe(false);
  await act(async () => toggle.click());
  expect(toggle.checked).toBe(true);
  expect(visible()).toBe(true);
  await act(async () => toggle.click());
  expect(visible()).toBe(false);
  expect(action).not.toHaveBeenCalled();
});
test("applies the saved prefix once on creation and uses the original name on checkout", async () => {
  await act(async () =>
    root.render(
      <>
        <GitBranchPrefixSetting />
        <RepositoryActions workspacePath="repo" />
      </>,
    ),
  );
  const prefix = container.querySelector<HTMLInputElement>('[aria-label="新分支前缀"]')!;
  await enter(prefix, "bad..name");
  await click("保存前缀");
  expect(prefix.getAttribute("aria-invalid")).toBe("true");
  await enter(prefix, "feature");
  await click("保存前缀");
  expect(document.activeElement).toBe(prefix);
  expect(prefix.value).toBe("feature/");
  const branch = container.querySelector<HTMLInputElement>("input[list]")!;
  await enter(branch, "release");
  await click("切换分支");
  await click("创建并切换到 feature/release");
  await enter(branch, "feature/release");
  await click("创建并切换");
  expect(action.mock.calls.map(([req]) => req.action)).toEqual([
    { kind: "checkout", branch: "release" },
    { kind: "create-branch", branch: "feature/release" },
    { kind: "create-branch", branch: "feature/release" },
  ]);
});
test("keeps branch prefix edits explicit during IME input and reloads a conflicting draft", async () => {
  const key = "codexBun.git.branchPrefix";
  localStorage.setItem(key, "feature/");
  await act(async () => root.render(<GitBranchPrefixSetting />));
  const prefix = container.querySelector("input")!;
  await enter(prefix, "feature");
  expect(findButton("保存前缀")).toBeUndefined();

  await enter(prefix, "draft");
  const enterDuringComposition = new KeyboardEvent("keydown", {
    key: "Enter",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => prefix.dispatchEvent(enterDuringComposition));
  expect(enterDuringComposition.defaultPrevented).toBe(true);
  expect(localStorage.getItem(key)).toBe("feature/");
  await click("取消");
  expect(prefix.value).toBe("feature/");
  expect(document.activeElement).toBe(prefix);

  await enter(prefix, "draft");
  await updateFromAnotherWindow(key, "team/");
  expect(prefix.value).toBe("draft");
  expect(findButton("保存前缀")).toBeUndefined();
  await click("重新载入");
  expect(prefix.value).toBe("team/");
  expect(document.activeElement).toBe(prefix);
});
test("shows writing actions above six-row Git editors and restores focus after draft actions", async () => {
  const key = "codexBun.git.commitMessageInstructions";
  await act(async () => root.render(<GitSettings />));
  const [commit, pr] = container.querySelectorAll("textarea");
  for (const editor of [commit, pr]) {
    expect(editor.rows).toBe(6);
    expect(editor.classList.contains("settings-editor-six-rows")).toBe(true);
    expect(findButton("保存指令", editor.form!)).toBeUndefined();
  }
  const form = commit.form!;
  await enter(commit, "  ");
  expect(findButton("保存指令", form)).toBeUndefined();
  await enter(commit, "  Draft instructions\nSecond line  ");
  const save = findButton("保存指令", form)!;
  expect(save.compareDocumentPosition(commit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await click("保存指令", form);
  expect(commit.value).toBe("Draft instructions\nSecond line");
  expect(localStorage.getItem(key)).toBe(commit.value);
  expect(document.activeElement).toBe(commit);
  expect(form.querySelector('[role="status"] [aria-hidden="true"]')?.textContent).toBe("✓ 已保存");
  expect(findButton("保存指令", form)).toBeUndefined();

  await enter(commit, "Cancel this");
  await click("取消修改", form);
  expect(document.activeElement).toBe(commit);
  expect(commit.value).toBe("Draft instructions\nSecond line");

  await enter(commit, "Keep my draft");
  await act(async () => pr.focus());
  await updateFromAnotherWindow(key, "Updated in another window");
  expect(document.activeElement).toBe(pr);
  expect(commit.value).toBe("Keep my draft");
  expect(form.querySelector('[role="status"]')?.textContent).toContain("其他窗口更改");
  expect(findButton("保存指令", form)).toBeUndefined();
  await click("重新载入", form);
  expect(commit.value).toBe("Updated in another window");
  expect(document.activeElement).toBe(commit);
});
test("opens the current project's file on demand and drops a previous project's late preview", async () => {
  const late = Promise.withResolvers<LocalPreparation>();
  preview
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ status: "missing" })
    .mockResolvedValueOnce({
      status: "review",
      relativePath: ".codex/environments/environment.toml",
      text: "new-project",
    });
  await act(async () =>
    root.render(
      <ProjectEnvironmentSettings
        currentPath="B"
        items={[
          { path: "A", name: "First" },
          { path: "B", name: "Second" },
        ]}
      />,
    ),
  );
  const select = container.querySelector("select")!;
  expect(select.value).toBe("B");
  expect(preview).not.toHaveBeenCalled();
  async function expand() {
    await act(async () => {
      const details = container.querySelector("details")!;
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
  }
  await expand();
  expect(preview.mock.calls[0][0]).toEqual({ workspacePath: "B", name: "environment.toml" });
  await act(async () => {
    select.value = "A";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expand();
  expect(container.textContent).toContain("文件已移除");
  await act(async () =>
    late.resolve({ status: "review", relativePath: "environment.toml", text: "stale-project" }),
  );
  expect(container.textContent).not.toContain("stale-project");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="刷新环境文件"]')!.click(),
  );
  expect(container.textContent).toContain("new-project");
  expect(preview.mock.calls.at(-1)![0]).toEqual({ workspacePath: "A", name: "environment.toml" });
  const picker = container.querySelector<HTMLSelectElement>('[aria-label="环境文件"]')!;
  preview.mockResolvedValueOnce({ status: "review", text: "team file" });
  await act(async () => {
    picker.value = "team.toml";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(preview.mock.calls.at(-1)![0]).toEqual({ workspacePath: "A", name: "team.toml" });
  expect(container.textContent).toContain("team file");
});
