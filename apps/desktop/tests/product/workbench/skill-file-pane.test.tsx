// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ProjectWorkbench } from "@renderer/features/home/components/ProjectWorkbench";
import { ResourceNavigationProvider } from "@renderer/features/composer/resourceNavigation";
import { ComposerResourceText } from "@renderer/features/composer/components/resources/ComposerResourceDraft";
import { ResourceMention } from "@renderer/features/composer/components/resources/ResourceMention";
import { projectDraft } from "@renderer/features/composer/components/resources/inlineResourceDraft";
import { openSkillFile } from "@renderer/features/projectTools/skillFileNavigation";
import type { ComposerResourceTarget } from "@shared/composer/composerResources";
import type { Workspace } from "@shared/workspace/workspace";

const { readTarget, getProjectFile, getProjectDirectory } = vi.hoisted(() => ({
  readTarget: vi.fn(),
  getProjectFile: vi.fn(),
  getProjectDirectory: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { readComposerResourceTarget: readTarget } }),
}));
vi.mock("@renderer/services/composer/composerResources", () => ({
  listComposerResources: async () => ({ names: [], partial: false }),
}));
vi.mock("@renderer/services/projectTools/files", () => ({
  getProjectFile,
  getProjectDirectory,
}));

const project = { path: "D:/project/one", name: "One" };
const draft = projectDraft("draft stays", [{ kind: "skills", name: "Skill", handle: "composer" }]);
const props: Omit<ComponentProps<typeof ProjectWorkbench>, "workspace" | "children"> = {
  threadActions: null,
  notice: null,
  navigationLock: "",
  projectSelectionPending: false,
  onProjectNavigationLock: () => {},
  busy: false,
  selectionVersion: 0,
  activeThreadId: null,
  onActivate: async () => true,
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(workspace: Workspace | null = project, pending = false) {
  await act(async () => {
    root.render(
      <ResourceNavigationProvider
        workspacePath={workspace?.path}
        onComputer={() => {}}
        onPlugin={() => {}}
      >
        {workspace && (
          <ProjectWorkbench {...props} workspace={workspace} projectSelectionPending={pending}>
            {() => (
              <>
                <textarea defaultValue={draft.text} />
                <ComposerResourceText draft={draft} workspacePath={workspace.path} />
                <ResourceMention
                  kind="skills"
                  name="Skill"
                  browseHandle="history"
                  workspacePath={workspace.path}
                />
              </>
            )}
          </ProjectWorkbench>
        )}
      </ResourceNavigationProvider>,
    );
  });
}

async function activate(selector: string) {
  const button = host.querySelector<HTMLButtonElement>(selector)!;
  await act(async () => {
    button.focus();
    button.click();
  });
  return button;
}

function tabs() {
  return [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
}

test("composer and history resolve handles into focused read-only Markdown file tabs", async () => {
  readTarget.mockImplementation(async ({ handle }: { handle: string }) => ({
    kind: "skill",
    name: "Skill",
    markdown: `# ${handle}\n\n[local](file:///D:/private.txt) ![remote](https://example.com/private.png)`,
  }));
  await render();
  const textarea = host.querySelector("textarea")!;
  const opener = await activate(".composer-inline-mention");
  expect(readTarget).toHaveBeenLastCalledWith(
    { workspacePath: project.path, handle: "composer" },
    { maxRequestTime: 16_000 },
  );
  expect(tabs()[0]?.textContent).toBe("Skill · SKILL.md");
  expect(document.activeElement).toBe(tabs()[0]);
  expect(host.querySelector('[data-tool-panel="file"]:not([hidden]) h1')?.textContent).toBe(
    "composer",
  );
  expect(host.querySelector('[data-tool-panel="file"] :is(a, img, textarea)')).toBeNull();
  expect(host.querySelector("dialog")).toBeNull();
  expect(getProjectFile).not.toHaveBeenCalled();
  expect(getProjectDirectory).not.toHaveBeenCalled();

  await activate('[aria-label="关闭右侧栏"]');
  expect(document.activeElement).toBe(opener);
  expect(host.querySelector("textarea")).toBe(textarea);
  expect(textarea.value).toBe("draft stays");
  await activate(".resource-mention");
  expect(tabs()).toHaveLength(2);
  expect(document.activeElement).toBe(tabs()[1]);
  expect(host.querySelector('[data-tool-panel="file"]:not([hidden]) h1')?.textContent).toBe(
    "history",
  );
  await activate(".composer-inline-mention");
  expect(tabs()).toHaveLength(2);
  expect(document.activeElement).toBe(tabs()[0]);

  await act(async () => {
    tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(document.activeElement).toBe(tabs()[1]);
  expect(host.querySelector('[data-tool-panel="file"]:not([hidden]) h1')?.textContent).toBe(
    "history",
  );
});

test("a project change invalidates pending reads, snapshots and mismatched plugin handoffs", async () => {
  let complete!: (value: ComposerResourceTarget) => void;
  readTarget.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  await render();
  await act(async () => {
    expect(openSkillFile(project.path, "Plugin skill", "# Old snapshot", "plugin:skill")).toBe(
      true,
    );
  });
  expect(host.textContent).toContain("Old snapshot");
  await activate(".resource-mention");
  const other = { path: "D:/project/two", name: "Two" };
  await render(other, true);
  expect(openSkillFile(other.path, "Plugin skill", "# Pending handoff", "plugin:skill")).toBe(
    false,
  );
  await render(other);
  await act(async () => complete({ kind: "skill", name: "Skill", markdown: "# Late result" }));
  expect(openSkillFile(project.path, "Plugin skill", "# Late handoff", "plugin:skill")).toBe(false);
  expect(host.textContent).not.toMatch(/Old snapshot|Pending handoff|Late result|Late handoff/);
  await render();
  expect(host.textContent).not.toContain("Old snapshot");
});

test("a projectless workbench accepts the plugin handoff without exposing project tools", async () => {
  await render(null);
  expect(openSkillFile(undefined, "Plugin skill", "# No workspace", "plugin:skill")).toBe(false);

  const scratch: Workspace = { path: "D:/scratch", name: "Scratch", kind: "projectless" };
  await render(scratch);
  const toggle = host.querySelector<HTMLButtonElement>(".project-tools-toggle")!;
  await act(async () => toggle.click());
  const launcher = host.querySelector('.tools-start[aria-label="工具选择器"]');
  expect(launcher?.querySelector('input[type="search"]')).toBeTruthy();
  expect(launcher?.querySelector(".tools-cards")).toBeNull();
  expect(launcher?.querySelector(".thread-summary-trigger")).toBeNull();
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-controls")).toBeNull();
  for (const workspacePath of [scratch.path, undefined]) {
    await act(async () => {
      expect(
        openSkillFile(workspacePath, "Plugin skill", "# Authorized snapshot", "plugin:skill"),
      ).toBe(true);
    });
    expect(host.querySelector('[data-tool-panel="file"] h1')?.textContent).toBe(
      "Authorized snapshot",
    );
  }
  expect(host.querySelector(".tools-cards")).toBeNull();
  await act(async () => {
    tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  });
  expect(host.querySelector(".project-tools")).toBeNull();
  expect(document.activeElement).toBe(toggle);
});
