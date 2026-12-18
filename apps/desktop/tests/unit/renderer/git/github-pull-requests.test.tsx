// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { RepositoryActions } from "@renderer/features/git/components/RepositoryActions";
import { GitSettings } from "@renderer/features/settings/components/git/GitSettings";

const rpc = vi.hoisted(() => ({
  start: vi.fn(),
  detail: vi.fn(),
  generate: vi.fn(),
  cancel: vi.fn(),
}));
const head = "a".repeat(40);
const entry = {
  number: 18,
  title: "Review",
  body: "",
  url: "https://github.com/team/review/pull/18",
};
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({
    request: {
      getRepositoryState: async () => ({
        branch: "feature/pr",
        head,
        branches: ["feature/pr"],
        remotes: [{ name: "origin", url: "https://github.com/team/review" }],
      }),
      listGitHubEntries: async () => [entry],
      getGitHubDetail: rpc.detail,
      startRepositoryAction: rpc.start,
      generateGitHubPullRequest: rpc.generate,
      cancelGitHubPullRequestGeneration: rpc.cancel,
    },
  }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  rpc.start.mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function mount() {
  await act(async () =>
    root.render(
      <>
        <GitSettings />
        <RepositoryActions workspacePath="project" />
      </>,
    ),
  );
  await act(async () => {
    container.querySelector<HTMLDetailsElement>(".repository-actions > details")!.open = true;
  });
}

function button(label: string) {
  return [...container.querySelectorAll("button")].find((element) => element.textContent === label);
}

async function editField(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("saved instructions generate editable fields and only explicit creation submits the edited values", async () => {
  await mount();
  const settings = container.querySelector<HTMLFormElement>(
    'form[aria-label="PR 标题和说明生成指令"]',
  )!;
  await editField(settings.querySelector("textarea")!, "Use concise bullets");
  await act(async () => settings.requestSubmit());
  const form = container.querySelector<HTMLFormElement>(".github-pull-request form")!;
  await act(async () => {
    form.closest("details")!.open = true;
  });
  const title = form.querySelector<HTMLInputElement>('[name="title"]')!;
  const body = form.querySelector<HTMLTextAreaElement>('[name="body"]')!;
  rpc.generate.mockResolvedValue({ base: "release", title: "Generated", body: "Generated body" });
  await act(async () => button("生成 PR 标题和说明")!.click());
  expect(rpc.generate).toHaveBeenCalledWith(
    {
      workspacePath: "project",
      requestId: expect.any(String),
      branch: "feature/pr",
      head,
      base: undefined,
      instructions: "Use concise bullets",
    },
    { maxRequestTime: 120000 },
  );
  expect(title.value).toBe("Generated");
  expect(body.value).toBe("Generated body");
  await editField(title, "Edited");
  await editField(body, "Edited body");
  rpc.generate.mockRejectedValue(new Error("generation failed"));
  await act(async () => button("生成 PR 标题和说明")!.click());
  expect(form.textContent).toContain("generation failed");
  expect(rpc.start).not.toHaveBeenCalled();
  await act(async () => form.requestSubmit());
  expect(rpc.start).toHaveBeenCalledExactlyOnceWith(
    {
      workspacePath: "project",
      action: {
        kind: "create-pr",
        head,
        branch: "feature/pr",
        base: "release",
        title: "Edited",
        body: "Edited body",
        draft: true,
      },
    },
    { maxRequestTime: 90000 },
  );
});

test("cancel releases the form and a late result cannot overwrite a newer edit", async () => {
  await mount();
  const form = container.querySelector<HTMLFormElement>(".github-pull-request form")!;
  await act(async () => {
    form.closest("details")!.open = true;
  });
  let finish!: (value: object) => void;
  rpc.generate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => button("生成 PR 标题和说明")!.click());
  expect(button("确认创建 PR…")!.disabled).toBe(true);
  await act(async () => button("取消生成")!.click());
  expect(rpc.cancel).toHaveBeenCalledWith({
    workspacePath: "project",
    requestId: rpc.generate.mock.calls[0][0].requestId,
  });
  const title = form.querySelector<HTMLInputElement>('[name="title"]')!;
  await editField(title, "My draft");
  await act(async () => finish({ base: "old", title: "Late", body: "Late" }));
  expect(title.value).toBe("My draft");
  rpc.generate.mockResolvedValue({
    base: "release",
    title: "Local",
    body: "Files changed",
    source: "local",
  });
  await act(async () => button("生成 PR 标题和说明")!.click());
  expect(title.value).toBe("Local");
  expect(form.textContent).toContain("本地摘要不应用自定义写作指令");
  expect(form.textContent).toContain("设置 → 配置 → 供应商");
  expect(rpc.start).not.toHaveBeenCalled();
});

test("Git settings set the local PR defaults used by RepositoryActions and restore them on remount", async () => {
  rpc.detail.mockResolvedValue({
    ...entry,
    comments: [],
    pullRequest: { state: "OPEN", isDraft: false },
  });
  await mount();
  const form = container.querySelector<HTMLFormElement>(".github-pull-request form")!;
  await act(async () => {
    form.closest("details")!.open = true;
  });
  const checkbox = form.querySelector<HTMLInputElement>('input[name="draft"]')!;
  expect(checkbox.checked).toBe(true);
  const settingLabel = (element: Element) =>
    document.getElementById(element.getAttribute("aria-labelledby")!)?.textContent;
  const draftSwitch = [
    ...container.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
  ].find((element) => settingLabel(element) === "默认创建草稿 PR")!;
  await act(async () => draftSwitch.click());
  expect(checkbox.checked).toBe(false);
  const input = form.querySelector<HTMLInputElement>('input[name="title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "New PR",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => form.requestSubmit());
  expect(rpc.start.mock.calls[0][0]).toEqual({
    workspacePath: "project",
    action: {
      kind: "create-pr",
      branch: "feature/pr",
      head,
      base: undefined,
      title: "New PR",
      body: "",
      draft: false,
    },
  });

  await act(async () => button("读取列表")!.click());
  await act(async () => button("#18 Review")!.click());
  const mergeSetting = [
    ...container.querySelectorAll<HTMLSelectElement>(".settings-center-section select"),
  ].find((element) => settingLabel(element) === "默认 PR 合并方式")!;
  const strategy = container.querySelector<HTMLSelectElement>(".github-pull-request select")!;
  await act(async () => {
    mergeSetting.value = "rebase";
    mergeSetting.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(strategy.value).toBe("rebase");
  await act(async () => button("确认合并 PR #18…")!.click());
  expect(rpc.start.mock.calls[1][0]).toEqual({
    workspacePath: "project",
    action: { kind: "merge-pr", number: 18, url: entry.url, strategy: "rebase" },
  });

  await act(async () => root.render(null));
  await mount();
  expect(container.querySelector<HTMLInputElement>('input[name="draft"]')!.checked).toBe(false);
  await act(async () => button("读取列表")!.click());
  await act(async () => button("#18 Review")!.click());
  expect(container.querySelector<HTMLSelectElement>(".github-pull-request select")!.value).toBe(
    "rebase",
  );
  rpc.detail.mockResolvedValue({
    ...entry,
    comments: [],
    pullRequest: { state: "OPEN", isDraft: true },
  });
  await act(async () => button("#18 Review")!.click());
  expect(button("确认合并 PR #18…")).toBeUndefined();
  expect(rpc.start).toHaveBeenCalledTimes(2);
});
