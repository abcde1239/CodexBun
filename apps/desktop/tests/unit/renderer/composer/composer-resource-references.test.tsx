// @vitest-environment jsdom
import { act, useState, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "@renderer/features/composer/components/Composer";
import {
  listComposerResources,
  type ComposerResourceList,
  type ComposerResourceReference,
} from "@renderer/services/composer/composerResources";
import {
  composerSnapshotKey,
  composerSnapshots,
} from "@renderer/services/composer/composerSnapshots";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";

import { getProjectDirectory, searchProjectPaths } from "@renderer/services/projectTools/files";
import { getPlanModeAvailability } from "@renderer/services/conversations/planMode";

vi.mock("@renderer/services/composer/composerResources", () => ({
  listComposerResources: vi.fn(),
}));
vi.mock("@renderer/services/projectTools/files", () => ({
  getProjectDirectory: vi.fn(),
  searchProjectPaths: vi.fn(async () => []),
}));
vi.mock("@renderer/services/conversations/planMode", () => ({ getPlanModeAvailability: vi.fn() }));

const { readChats } = vi.hoisted(() => ({
  readChats: vi.fn(
    async () => [] as { id: string; title: string; workspacePath: string; projectName: string }[],
  ),
}));
vi.mock("@renderer/services/platform/electrobun", async (original) => ({
  ...(await original<typeof import("@renderer/services/platform/electrobun")>()),
  getDesktopRpc: async () => ({ request: { listChatDirectory: readChats } }),
}));
type Props = ComponentProps<typeof Composer>;
const skill: ComposerResourceReference = { kind: "skills", name: "Review", handle: "opaque-1" };
const app: ComposerResourceReference = { kind: "apps", name: "Calendar", handle: "opaque-2" };
const plugin: ComposerResourceReference = {
  kind: "plugins",
  name: "Workspace Tools",
  handle: "opaque-3",
};
const iconSpace = "\u2003\u2060\u2004\u2060";
const submitKey = "codexBun.composer.submitKey";
const runningIntentKey = "codexBun.composer.runningSubmitIntent";
let host: HTMLDivElement;
let root: Root;
const onSend = vi.fn();
const onQueue = vi.fn();
const onSteer = vi.fn();
const onContinue = vi.fn();
const onChange = vi.fn();
const modal = HTMLDialogElement.prototype;

beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
  vi.mocked(listComposerResources).mockImplementation(async (_, kind) =>
    kind === "skills"
      ? { names: [skill.name, "Name only"], partial: false, references: [skill] }
      : kind === "apps"
        ? { names: [app.name], partial: false, references: [app] }
        : { names: [plugin.name, "Unreferenceable"], partial: false, references: [plugin] },
  );
  Object.defineProperties(modal, {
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
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.useRealTimers();
  for (const key of [submitKey, runningIntentKey]) localStorage.removeItem(key);
  Reflect.deleteProperty(modal, "showModal");
  Reflect.deleteProperty(modal, "close");
  vi.resetAllMocks();
  composerSnapshots.clear();
  vi.unstubAllGlobals();
});

function Controlled({
  initialDraft = "",
  initialRefs = [],
  ...props
}: Partial<Props> & {
  initialDraft?: string;
  initialRefs?: ComposerResourceReference[];
}) {
  const [draft, edit] = useState(initialDraft);
  const [references, setReferences] = useState(initialRefs);
  return (
    <Composer
      workspacePath="registered"
      catalogEnabled
      projectFilesEnabled
      newChat={false}
      draft={draft}
      onEdit={edit}
      disabled={false}
      pending={false}
      stopping={false}
      resourceReferences={references}
      onResourceReferencesChange={(next) => {
        onChange(next);
        setReferences(next);
      }}
      onSend={(images, options) => onSend(images, options, references)}
      onQueue={onQueue}
      onSteer={onSteer}
      onContinue={onContinue}
      {...props}
    />
  );
}
const render = async (props: ComponentProps<typeof Controlled> = {}) =>
  act(async () => root.render(<Controlled {...props} />));
const editor = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
const action = () => host.querySelector<HTMLButtonElement>(".composer-action:not(.composer-add)")!;
const locate = (label: string) =>
  [...host.querySelectorAll("button")].find((button) =>
    (button.getAttribute("aria-label") ?? button.textContent).startsWith(label),
  );
const click = async (label: string) => {
  const button = locate(label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
};
const openPicker = async () => {
  await act(async () =>
    locate("添加文件等内容")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })),
  );
  await click("浏览资源目录");
  await click("技能");
};
async function key(name: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => editor().dispatchEvent(event));
  return event;
}
async function focusAt(offset: number) {
  await act(async () => {
    editor().setSelectionRange(offset, offset);
    editor().focus();
  });
}

test("picker reference and name-only actions stay separate; a chip works with native keyboard activation", async () => {
  await render();
  await openPicker();
  await click("引用技能 Review");
  expect(onChange).toHaveBeenLastCalledWith([skill]);
  expect(editor().value).toBe(iconSpace + skill.name);
  expect(document.activeElement).toBe(editor());
  expect(host.textContent).toContain("添加消息或图片后发送");
  expect(action().disabled).toBe(true);
  await key("Enter");
  expect(onSend).not.toHaveBeenCalled();
  expect(host.innerHTML).not.toContain(skill.handle);
  await openPicker();
  expect(locate("已引用技能 Review")?.disabled).toBe(true);
  await click("Review");
  expect(editor().value).toBe(iconSpace + "Review Review ");
  expect(onChange).toHaveBeenCalledTimes(1);
  const chip = locate("移除技能引用 Review")!;
  expect(chip.type).toBe("button");
  chip.focus();
  expect(document.activeElement).toBe(chip);
  // jsdom does not synthesize native Enter/Space activation; dispatch its resulting click.
  await click("移除技能引用 Review");
  expect(document.activeElement).toBe(editor());
  expect(onChange).toHaveBeenLastCalledWith([]);
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith([], undefined, []);
});

test("cap keeps the name action available but prevents a ninth reference", async () => {
  await render({
    initialRefs: Array.from({ length: 8 }, (_, i) => ({
      ...skill,
      name: `Skill ${i}`,
      handle: `slot-${i}`,
    })),
  });
  await openPicker();
  expect(locate("引用技能 Review")?.disabled).toBe(true);
  await click("引用技能 Review");
  expect(onChange).not.toHaveBeenCalled();
  await click("Name only");
  expect(editor().value).toContain("Name only");
  expect(host.querySelectorAll(".composer-inline-mention")).toHaveLength(8);
});

test.each(["queue", "steer"])(
  "selected references always queue instead of steering under %s",
  async (intent) => {
    localStorage.setItem(runningIntentKey, intent);
    await render({
      initialRefs: [skill],
      initialDraft: "question",
      pending: true,
      onStop: vi.fn(),
    });
    expect(action().disabled).toBe(false);
    expect(action().getAttribute("aria-label")).toBe("排队发送");
    await key("Enter");
    expect(onQueue).toHaveBeenCalledOnce();
    expect(onSteer).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  },
);

test("references cannot continue a response, submit a plan, or submit outside eligible main chat", async () => {
  const plan = { selected: true, onToggle: vi.fn() };
  await render({ initialRefs: [skill], interrupted: true });
  expect(action().getAttribute("aria-label")).not.toBe("继续回复");
  await key("Enter");
  expect(onContinue).not.toHaveBeenCalled();
  for (const props of [
    { plan },
    { catalogEnabled: false },
    { newChat: null },
    { onResourceReferencesChange: undefined },
  ]) {
    await render({ draft: "question", ...props });
    expect(action().disabled).toBe(true);
    await key("Enter");
  }
  expect(onSend).not.toHaveBeenCalled();
  await render({ draft: "question", plan: { ...plan, selected: false } });
  expect(action().disabled).toBe(false);
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith([], undefined, [skill]);
});

async function attachImage() {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])], "x.png", {
    type: "image/png",
  });
  Object.defineProperty(input, "files", { value: [file] });
  const read = Promise.withResolvers<void>();
  class ObservedReader extends FileReader {
    override readAsDataURL(blob: Blob) {
      this.addEventListener("loadend", () => read.resolve(), { once: true });
      super.readAsDataURL(blob);
    }
  }
  vi.stubGlobal("FileReader", ObservedReader);
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await read.promise;
  });
  expect(host.querySelector(".composer-attachments img")).toBeTruthy();
}

test("an image alone meets the existing content requirement with a reference", async () => {
  await render({ initialRefs: [skill] });
  await attachImage();
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith(
    ["data:image/png;base64,iVBORw0KGgo="],
    undefined,
    [skill],
  );
});

test("a pending send hides submitted chips and prevents resubmission until settlement", async () => {
  const receipt = Promise.withResolvers<boolean>();
  onSend.mockReturnValueOnce(receipt.promise);
  await render({ initialRefs: [skill], initialDraft: "question" });
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith([], undefined, [skill]);
  await render({ resourceReferences: [app] });
  expect(locate("移除技能引用 Review")).toBeUndefined();
  expect(locate("移除应用引用 Calendar")).toBeUndefined();
  await key("Enter");
  expect(onChange).not.toHaveBeenCalled();
  expect(onSend).toHaveBeenCalledTimes(1);
  await act(async () => receipt.reject(new Error("rejected fixture")));
  expect(locate("移除应用引用 Calendar")?.disabled).toBe(false);
});

test("a delayed $ directory cannot race Enter into a plain send, and IME confirmation does not select", async () => {
  const late = Promise.withResolvers<ComposerResourceList>();
  vi.mocked(listComposerResources).mockReturnValueOnce(late.promise);
  await render({ initialDraft: "请 $Re 检查" });
  await focusAt(5);
  expect(host.textContent).toContain("正在读取引用建议");
  expect((await key("Enter")).defaultPrevented).toBe(true);
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => late.resolve({ names: [skill.name], partial: false, references: [skill] }));
  expect(host.querySelector('[role="option"]')?.textContent).toContain("Review");
  expect((await key("Enter", { isComposing: true })).defaultPrevented).toBe(false);
  expect((await key("Enter", { keyCode: 229 })).defaultPrevented).toBe(false);
  await act(async () =>
    editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect((await key("Enter")).defaultPrevented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  await act(async () =>
    editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  expect(host.querySelector('[role="option"]')?.textContent).toContain("Review");
  expect((await key("Enter")).defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...skill, draftOffset: 2 }]);
  expect(editor().value).toBe("请 " + iconSpace + skill.name + " 检查");
  expect(document.activeElement).toBe(editor());
  expect(onSend).not.toHaveBeenCalled();
});

test("empty/error results keep plain Enter safe until Escape; Ctrl+Enter remains explicit", async () => {
  vi.mocked(listComposerResources).mockRejectedValue(new Error("offline"));
  await render({ initialDraft: "$Unmatched" });
  await focusAt(10);
  expect(host.textContent).toContain("未能读取完整目录");
  expect((await key("Enter")).defaultPrevented).toBe(true);
  expect(onSend).not.toHaveBeenCalled();
  expect((await key("Escape")).defaultPrevented).toBe(true);
  expect(host.textContent).not.toContain("未能读取完整目录");
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith([], undefined, []);
  localStorage.setItem(submitKey, "ctrl-enter");
  await act(async () => {
    editor().blur();
    window.dispatchEvent(new StorageEvent("storage", { key: submitKey }));
  });
  await focusAt(10);
  expect(host.textContent).toContain("未能读取完整目录");
  await key("Enter", { ctrlKey: true });
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(onChange).not.toHaveBeenCalled();
});

const optionTitles = () =>
  [...host.querySelectorAll('[role="option"] bdi')].map((element) => element.textContent);
const groups = () =>
  [...host.querySelectorAll(".composer-suggestions-heading")].map((element) => element.textContent);
async function typeDraft(next: string, cursor = next.length) {
  const field = editor();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, next);
    field.setSelectionRange(cursor, cursor);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const computerLabel = () => host.querySelector('.composer-inline-mention[data-kind="computer"]');
const computerPermissions: Props["permissions"] = {
  mode: "request-approval",
  disabled: false,
  availability: { status: "ready", modes: ["request-approval"] },
  onChange: vi.fn(),
};

test("restored, typed and dismissed @computer can be sent as ordinary text", async () => {
  const onSendComputer = vi.fn();
  await render({ onSendComputer, initialDraft: "@Computer restored" });
  await focusAt(editor().value.length);
  await key("Enter");
  expect(onSend).toHaveBeenCalledTimes(1);
  await typeDraft("@cOMpUtEr");
  expect(optionTitles()).toEqual(["电脑"]);
  expect(computerLabel()).toBeNull();
  await key("Escape");
  await key("Enter");
  expect(editor().value).toBe("@cOMpUtEr");
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(onSendComputer).not.toHaveBeenCalled();
});

test("choosing Computer binds the local task, preserves suffix edits and blocks queuing", async () => {
  const onSendComputer = vi.fn();
  const props = { onSendComputer, permissions: computerPermissions };
  await render(props);
  await focusAt(0);
  vi.mocked(listComposerResources).mockResolvedValue({
    names: ["Unified-computer-use", "Computer Use"],
    partial: true,
    references: [
      { kind: "plugins", name: "Unified-computer-use", handle: "runtime-unified" },
      { kind: "plugins", name: "Computer Use", handle: "runtime-desktop" },
    ],
  });
  await typeDraft("@c");
  expect(optionTitles()).toContain("Computer Use");
  await typeDraft("@Comp");
  expect(optionTitles()).toEqual(["电脑"]);
  expect(host.querySelector(".composer-suggestions-status")).toBeNull();
  await typeDraft("@电");
  expect(optionTitles()).toEqual(["电脑"]);
  expect(computerLabel()).toBeNull();
  await key("Enter");
  expect(editor().value).toBe("@Computer ");
  expect(computerLabel()?.textContent).toBe("@Computer");
  expect(computerLabel()?.querySelector("svg.computer-icon")).toBeTruthy();
  await typeDraft("@Computer 查看已打开的窗口");
  await render({ ...props, pending: true, onStop: vi.fn() });
  await key("Enter");
  expect(action().disabled).toBe(true);
  expect(onQueue).not.toHaveBeenCalled();
  await render(props);
  await key("Enter");
  expect(onSendComputer).toHaveBeenCalledExactlyOnceWith([], undefined);
  expect(onSend).not.toHaveBeenCalled();
});

test("replacing an identical marker, deleting it, or changing chat drops the binding", async () => {
  const onSendComputer = vi.fn();
  const props = { onSendComputer, permissions: computerPermissions };
  await render(props);
  await focusAt(0);
  async function chooseComputer() {
    await typeDraft("@cOm");
    await key("Enter");
    expect(computerLabel()).toBeTruthy();
  }
  await chooseComputer();
  await act(async () => {
    editor().setSelectionRange(0, editor().value.length);
    editor().dispatchEvent(
      new InputEvent("beforeinput", { bubbles: true, inputType: "insertFromPaste" }),
    );
  });
  await typeDraft("@Computer same prefix");
  expect(computerLabel()).toBeNull();
  await chooseComputer();
  await typeDraft("Computer task", 0);
  await typeDraft("@Computer task");
  expect(computerLabel()).toBeNull();
  await chooseComputer();
  await render({ ...props, reviewScope: "another-chat" });
  expect(computerLabel()).toBeNull();
  await render(props);
  expect(computerLabel()).toBeNull();
  await key("Enter");
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSendComputer).not.toHaveBeenCalled();
});

test("@ groups Add, plugins, apps and skills and selects a trusted plugin without sending", async () => {
  vi.mocked(getPlanModeAvailability).mockResolvedValue(true);
  const toggle = vi.fn();
  await render({ initialDraft: "请 @ 检查", plan: { selected: false, onToggle: toggle } });
  await focusAt(3);
  expect(groups()).toEqual(["添加", "插件", "技能", "应用"]);
  expect(optionTitles()).toEqual(["文件和文件夹", plugin.name, skill.name, app.name]);
  expect(getPlanModeAvailability).not.toHaveBeenCalled();
  expect(listComposerResources).toHaveBeenNthCalledWith(1, "registered", "plugins");
  expect(listComposerResources).toHaveBeenNthCalledWith(2, "registered", "apps");
  expect(listComposerResources).toHaveBeenNthCalledWith(3, "registered", "skills");
  expect(editor().getAttribute("aria-activedescendant")).toBe(
    host.querySelector('[role="option"][aria-selected="true"]')?.id,
  );
  await typeDraft("请 @Work 检查", 7);
  expect(optionTitles()).toEqual([plugin.name]);
  expect(listComposerResources).toHaveBeenCalledTimes(3);
  await key("Enter");
  expect(toggle).not.toHaveBeenCalled();
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...plugin, draftOffset: 2 }]);
  expect(editor().value).toBe("请 " + iconSpace + plugin.name + " 检查");
  expect(locate("移除插件引用 Workspace Tools")).toBeTruthy();
  expect(host.innerHTML).not.toContain(plugin.handle);
  expect(onSend).not.toHaveBeenCalled();
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith([], undefined, [{ ...plugin, draftOffset: 2 }]);
});

test("@ searches installed plugin display names without reading or offering chats", async () => {
  const word = {
    ...plugin,
    name: "documents",
    builtinPluginId: "documents@openai-primary-runtime" as const,
  };
  vi.mocked(listComposerResources).mockImplementation(async (_path, kind) => ({
    names: kind === "plugins" ? ["documents"] : [],
    references: kind === "plugins" ? [word] : [],
    partial: false,
  }));
  readChats.mockResolvedValue([
    { id: "other-thread", title: "外部讨论", workspacePath: "elsewhere", projectName: "Beta" },
  ]);
  await render();
  await focusAt(0);
  await typeDraft("@wOrD");
  expect(optionTitles()).toEqual(["Word 文档"]);
  await key("Enter");
  expect(onChange.mock.lastCall?.[0][0]).toMatchObject({ handle: word.handle, name: "documents" });
  await click("移除插件引用 Documents");
  await focusAt(0);
  await typeDraft("@外部");
  expect(optionTitles()).toEqual([]);
  expect(readChats).not.toHaveBeenCalled();
  await key("Enter");
  expect(editor().value).toBe("@外部");
  expect(onSend).not.toHaveBeenCalled();
  readChats.mockResolvedValue([]);
});

test("@ excludes bare-name results, and switching to $ ignores late plugin data", async () => {
  const late = Promise.withResolvers<ComposerResourceList>();
  vi.mocked(listComposerResources).mockImplementation(async (_, kind) => {
    if (kind === "plugins") return late.promise;
    const reference = kind === "skills" ? skill : app;
    return { names: [reference.name, "Name only"], partial: false, references: [reference] };
  });
  await render({ initialDraft: "@" });
  await focusAt(1);
  expect(host.textContent).toContain("正在读取引用建议");
  await typeDraft("$");
  expect(optionTitles()).toEqual([skill.name, app.name]);
  await act(async () =>
    late.resolve({ names: [plugin.name], partial: false, references: [plugin] }),
  );
  expect(optionTitles()).toEqual([skill.name, app.name]);
  expect(groups()).toEqual(["技能", "应用"]);
  await typeDraft("@Name");
  expect(optionTitles()).toEqual([]);
  await key("Enter");
  expect(onChange).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});

test("@ selects an openable skill by its handle when a plugin has the same display name", async () => {
  const sameNamePlugin = { ...plugin, name: skill.name };
  await composerSnapshots.read(composerSnapshotKey("registered", "skills"), async () => ({
    names: [skill.name],
    partial: false,
    references: [skill],
  }));
  vi.mocked(listComposerResources).mockResolvedValueOnce({
    names: [sameNamePlugin.name],
    partial: false,
    references: [sameNamePlugin],
  });
  await render({ initialDraft: "请 @rEv 检查" });
  await focusAt(6);
  expect(groups()).toEqual(["插件", "技能"]);
  expect(optionTitles()).toEqual([skill.name, skill.name]);
  expect(listComposerResources).not.toHaveBeenCalledWith("registered", "skills");

  const selected = () => host.querySelector('[role="option"][aria-selected="true"]');
  expect(selected()?.closest('[role="group"]')?.textContent).toBe("技能" + skill.name);
  await key("ArrowDown");
  expect(selected()?.closest('[role="group"]')?.textContent).toBe("插件" + skill.name);
  await key("ArrowDown");
  expect(selected()?.closest('[role="group"]')?.textContent).toBe("技能" + skill.name);
  await key("Enter");
  expect(locate("查看技能 Review")).toBeTruthy();
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...skill, draftOffset: 2 }]);
  expect(onSend).not.toHaveBeenCalled();
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith([], undefined, [{ ...skill, draftOffset: 2 }]);
});

test("the add menu lists enabled plugin references inline and inserts at the caret", async () => {
  const reference = {
    ...plugin,
    presentation: {
      displayName: "Documents",
      icon: "https://example.org/doc.png",
      shortDescription: "Create and edit documents",
    },
  };
  vi.mocked(listComposerResources).mockResolvedValue({
    names: [plugin.name, "Name only"],
    references: [reference],
    partial: false,
  });
  await render({ initialDraft: "前后" });
  await focusAt(1);
  await click("添加文件等内容");
  expect(listComposerResources).toHaveBeenCalledWith("registered", "plugins");
  const row = locate("Documents")!;
  expect(row.querySelector("img")?.getAttribute("src")).toBe(reference.presentation.icon);
  expect(row.textContent).toContain(reference.presentation.shortDescription);
  expect(locate("应用与技能")).toBeUndefined();
  expect(locate("Name only")).toBeUndefined();
  await click("Documents");
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...reference, draftOffset: 1 }]);
  expect(document.activeElement).toBe(editor());
  expect(onSend).not.toHaveBeenCalled();
  await click("添加文件等内容");
  expect(locate("Documents")?.disabled).toBe(true);
});

test("@ files opens the existing project directory; /plan calls the existing guarded toggle", async () => {
  vi.mocked(getProjectDirectory).mockResolvedValue({
    relativePath: "",
    entries: [{ name: "README.md", relativePath: "README.md", kind: "file" }],
    truncated: false,
  });
  vi.mocked(getPlanModeAvailability).mockResolvedValue(true);
  const onToggle = vi.fn();
  await render({ initialDraft: "@", plan: { selected: false, onToggle } });
  await focusAt(1);
  await key("Enter");
  expect(getProjectDirectory).toHaveBeenCalledExactlyOnceWith("registered", "");
  expect(host.querySelector(".composer-add-panel")?.textContent).toContain("README.md");
  await click("README.md");
  expect(editor().value).toBe('"README.md" ');
  await typeDraft("请 @pl 检查", 5);
  expect(optionTitles()).toEqual([]);
  expect(onToggle).not.toHaveBeenCalled();
  await typeDraft("/plan");
  expect(optionTitles()).toEqual(["计划模式"]);
  await key("Enter");
  expect(onToggle).toHaveBeenCalledOnce();
  expect(editor().value).toBe("");
  expect(onSend).not.toHaveBeenCalled();
});

test("/ selects only bound actions; navigation, IME, repeat and Escape never submit", async () => {
  const openSide = vi.fn();
  const onNewChat = vi.fn();
  await render({
    initialDraft: "/",
    onNewChat,
    slashActions: [{ id: "side", command: "side", title: "侧边聊天", onSelect: openSide }],
  });
  await focusAt(1);
  expect(groups()).toEqual([]);
  expect(optionTitles()).toEqual(["侧边聊天", "绘图", "新聊天"]);
  expect(listComposerResources).not.toHaveBeenCalled();
  await key("ArrowUp");
  expect(host.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe("新聊天");
  await key("Enter", { isComposing: true });
  await key("Enter", { repeat: true });
  expect(onNewChat).not.toHaveBeenCalled();
  await key("Escape");
  expect(optionTitles()).toEqual([]);
  await typeDraft("/new");
  expect(optionTitles()).toEqual(["新聊天"]);
  await key("Enter");
  expect(onNewChat).toHaveBeenCalledOnce();
  expect(openSide).not.toHaveBeenCalled();
  expect(editor().value).toBe("");
  expect(onSend).not.toHaveBeenCalled();
});

test("/ leaves literal paths and guarded new-chat drafts alone, and edits only the action token", async () => {
  const onNewChat = vi.fn();
  const perform = vi.fn();
  await render({
    initialDraft: "",
    onNewChat,
    slashActions: [
      { id: "existing-action", command: "inspect", title: "查看详情", onSelect: perform },
    ],
  });
  await focusAt(0);
  for (const text of ["/usr/local", "/usr", "/new/child", "C:/new", "正文 /new", "正文\n/new"]) {
    await typeDraft(text);
    expect(optionTitles()).toEqual([]);
  }
  await typeDraft("保留这行\n/ins 后缀", 9);
  expect(optionTitles()).toEqual(["查看详情"]);
  await key("Enter");
  expect(perform).toHaveBeenCalledOnce();
  expect(onNewChat).not.toHaveBeenCalled();
  expect(editor().value).toBe("保留这行\n 后缀");
  expect(onSend).not.toHaveBeenCalled();
  await render({ resourceReferences: [skill], onNewChat });
  await typeDraft("/");
  expect(optionTitles()).toEqual([]);
});

test("a project file marker coexists with an actual resource while offsets stay in plain text", async () => {
  vi.useFakeTimers();
  const onOpenProjectFile = vi.fn();
  vi.mocked(searchProjectPaths).mockResolvedValue(["docs/read me.md"]);
  await render({ initialDraft: "尾", initialRefs: [plugin], onOpenProjectFile });
  await focusAt(0);
  await typeDraft("@read " + editor().value, 5);
  await act(async () => vi.runOnlyPendingTimersAsync());
  await key("Enter");
  const quote = '"docs/read me.md"';
  expect(editor().value).toBe(`${quote} ${iconSpace}${plugin.name}尾`);
  const marker = () =>
    host.querySelector<HTMLElement>('.composer-inline-mention[data-kind="file"]');
  expect(marker()).toBeTruthy();
  expect(host.querySelector('.composer-inline-mention[data-kind="plugins"]')).toBeTruthy();
  expect(onChange).toHaveBeenLastCalledWith([{ ...plugin, draftOffset: quote.length + 1 }]);
  await act(async () => marker()!.click());
  expect(onOpenProjectFile).toHaveBeenCalledExactlyOnceWith("docs/read me.md");
  await typeDraft(editor().value.replace("read", "write"));
  expect(marker()).toBeNull();
  expect(host.querySelector('.composer-inline-mention[data-kind="plugins"]')).toBeTruthy();
  expect(onChange).toHaveBeenLastCalledWith([{ ...plugin, draftOffset: quote.length + 2 }]);
  expect(onSend).not.toHaveBeenCalled();
});

test.each(["attachment", "reference", "pending", "stopping"] as const)(
  "standalone commands do not select or submit with %s",
  async (blockedBy) => {
    const onSelect = vi.fn();
    await render({
      slashActions: [
        { id: "inspect", command: "inspect", title: "独立检查", standalone: true, onSelect },
      ],
      initialRefs: blockedBy === "reference" ? [plugin] : [],
      pending: blockedBy === "pending",
      stopping: blockedBy === "stopping",
      onStop: blockedBy === "pending" ? vi.fn() : undefined,
    });
    if (blockedBy === "attachment") await attachImage();
    await focusAt(editor().value.length);
    await typeDraft(`${editor().value}\n/inspect`);
    expect(optionTitles()).not.toContain("独立检查");
    await key("Enter");
    await act(async () => editor().form!.requestSubmit());
    expect(onSelect).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
    expect(editor().value).toContain("/inspect");
  },
);

test("exact standalone submit preserves a refused draft and clears it on acceptance", async () => {
  const onSelect = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValueOnce(true);
  await render({
    initialDraft: "/rename",
    slashActions: [
      {
        id: "rename",
        command: "rename",
        title: "重命名",
        executeOnSubmit: true,
        standalone: true,
        onSelect,
      },
    ],
  });
  expect(action().disabled).toBe(false);
  await act(async () => editor().form!.requestSubmit());
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(editor().value).toBe("/rename");
  expect(onSend).not.toHaveBeenCalled();

  await act(async () => editor().form!.requestSubmit());
  expect(onSelect).toHaveBeenCalledTimes(2);
  expect(editor().value).toBe("");
  expect(onSend).not.toHaveBeenCalled();
});

test.each(["rename", "pin", "archive", "status"])(
  "exact /%s stays local when its handler disappears",
  async (command) => {
    const initialDraft = `  /${command.toUpperCase()}  `;
    const onSelect = vi.fn();
    await render({
      initialDraft,
      slashActions: [{ id: command, command, title: command, executeOnSubmit: true, onSelect }],
    });
    expect(action().disabled).toBe(false);
    await render({ initialDraft });
    expect(action().disabled).toBe(true);
    await act(async () => editor().form!.requestSubmit());
    expect(editor().value).toBe(initialDraft);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();

    for (const intent of ["queue", "steer"]) {
      localStorage.setItem(runningIntentKey, intent);
      await render({ initialDraft, pending: true, onStop: vi.fn() });
      await act(async () => {
        locate("添加文件等内容")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      });
      expect(locate("排队发送")).toBeUndefined();
      expect(locate("引导当前回复")).toBeUndefined();
      await act(async () => editor().form!.requestSubmit());
      expect(editor().value).toBe(initialDraft);
    }
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSteer).not.toHaveBeenCalled();
  },
);

test("bare slash with an attachment keeps the empty menu open and blocks sending until Escape", async () => {
  const onNewChat = vi.fn();
  await render({ onNewChat });
  await attachImage();
  await focusAt(0);
  await typeDraft("/");
  expect(optionTitles()).toEqual([]);
  expect(host.querySelector('.composer-suggestions-panel [role="status"]')?.textContent).toContain(
    "当前没有可用的会话命令",
  );
  expect((await key("Enter")).defaultPrevented).toBe(true);
  expect(editor().value).toBe("/");
  expect(onNewChat).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  expect((await key("Escape")).defaultPrevented).toBe(true);
  expect(host.querySelector(".composer-suggestions-panel")).toBeNull();
  await key("Enter");
  expect(onSend).toHaveBeenCalledExactlyOnceWith(
    ["data:image/png;base64,iVBORw0KGgo="],
    undefined,
    [],
  );
});

test.each([false, true])(
  "fast apps stay selectable and preserve the active handle when slow plugins are inserted (explicit highlight: %s)",
  async (moveHighlight) => {
    const late = Promise.withResolvers<ComposerResourceList>();
    const firstApp = { ...app, name: "Tool Calendar" };
    const secondApp = { ...app, name: "Tool Mail", handle: "opaque-mail" };
    vi.mocked(listComposerResources)
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ names: [], partial: false, references: [firstApp, secondApp] });
    await render({ initialDraft: "请 @Tool 检查" });
    await focusAt(7);
    expect(optionTitles()).toEqual([firstApp.name, secondApp.name]);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("部分目录尚未加载");
    if (moveHighlight) await key("ArrowDown");
    const expected = moveHighlight ? secondApp : firstApp;
    const active = () => host.querySelector('[role="option"][aria-selected="true"]');
    expect(active()?.textContent).toBe(expected.name);
    const before = active()?.id;

    await act(async () => late.resolve({ names: [], partial: false, references: [plugin] }));
    expect(optionTitles()).toEqual([plugin.name, firstApp.name, secondApp.name]);
    expect(active()?.textContent).toBe(expected.name);
    expect(active()?.id).not.toBe(before);
    expect(editor().getAttribute("aria-activedescendant")).toBe(active()?.id);
    expect(host.textContent).not.toContain("部分目录尚未加载");
    await key("Enter");
    expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...expected, draftOffset: 2 }]);
    expect(onSend).not.toHaveBeenCalled();
  },
);

test("a loaded $ skill is actionable while the app request is still pending", async () => {
  const late = Promise.withResolvers<ComposerResourceList>();
  vi.mocked(listComposerResources)
    .mockResolvedValueOnce({ names: [], partial: false, references: [skill] })
    .mockReturnValueOnce(late.promise);
  await render({ initialDraft: "请 $Re 检查" });
  await focusAt(5);
  expect(optionTitles()).toEqual([skill.name]);
  await key("Enter");
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ ...skill, draftOffset: 2 }]);
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => late.resolve({ names: [], partial: false, references: [app] }));
  expect(host.querySelector(".composer-suggestions-panel")).toBeNull();
});

test("a preloaded partial skill is visible with its partial status until invalidated", async () => {
  const partial = { names: [skill.name], partial: true, references: [skill] };
  await composerSnapshots.read(composerSnapshotKey("registered", "skills"), async () => partial);
  const fresh = Promise.withResolvers<ComposerResourceList>();
  vi.mocked(listComposerResources).mockImplementation((_, kind) =>
    kind === "skills" ? fresh.promise : Promise.resolve({ names: [], partial: false }),
  );
  await render({ initialDraft: "$Re" });
  await focusAt(3);
  expect(optionTitles()).toEqual([skill.name]);
  expect(host.textContent).toContain("未能读取完整目录");
  expect(listComposerResources).not.toHaveBeenCalledWith("registered", "skills");

  act(publishResourceChange);
  expect(optionTitles()).toEqual([]);
  expect((await key("Enter")).defaultPrevented).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => fresh.resolve({ ...partial, partial: false }));
  expect(optionTitles()).toEqual([skill.name]);
  expect(host.textContent).not.toContain("未能读取完整目录");
});

test("old workspace app replies cannot replace the current menu or its pending status", async () => {
  const stale = Promise.withResolvers<ComposerResourceList>();
  const current = Promise.withResolvers<ComposerResourceList>();
  const otherApp = { ...app, name: "Project Two Calendar", handle: "opaque-project-two" };
  vi.mocked(listComposerResources).mockImplementation((path, kind) =>
    kind === "apps"
      ? path === "registered"
        ? stale.promise
        : current.promise
      : Promise.resolve({ names: [], partial: false, references: [plugin] }),
  );
  await render({ initialDraft: "@Calendar" });
  await focusAt(9);
  await render({ workspacePath: "project-two" });
  await act(async () => stale.resolve({ names: [], partial: false, references: [app] }));
  expect(optionTitles()).toEqual([]);
  expect(host.textContent).toContain("部分目录尚未加载");
  expect((await key("Enter")).defaultPrevented).toBe(true);
  expect(onSend).not.toHaveBeenCalled();
  await act(async () => current.resolve({ names: [], partial: false, references: [otherApp] }));
  expect(optionTitles()).toEqual([otherApp.name]);
});

test("a directory failure leaves successful options available and replaces the pending notice", async () => {
  const late = Promise.withResolvers<ComposerResourceList>();
  vi.mocked(listComposerResources)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ names: [], partial: false, references: [app] });
  await render({ initialDraft: "@Calendar" });
  await focusAt(9);
  expect(optionTitles()).toEqual([app.name]);
  await act(async () => late.reject(new Error("untrusted diagnostic")));
  expect(optionTitles()).toEqual([app.name]);
  expect(host.textContent).toContain("未能读取完整目录");
  expect(host.textContent).not.toContain("部分目录尚未加载");
  expect(host.textContent).not.toContain("untrusted diagnostic");
  await key("Enter");
  expect(onChange).toHaveBeenCalledExactlyOnceWith([app]);
});

test("renders all three references between words and removes only the edited occurrence", async () => {
  const initialRefs = [skill, plugin, app].map((ref, i) => ({ ...ref, draftOffset: i + 1 }));
  await render({ initialRefs, initialDraft: "甲乙丙丁" });
  const mirror = host.querySelector(".composer-text-mirror")!;
  expect(mirror.querySelectorAll("button")).toHaveLength(2);
  expect(mirror.querySelector("button")?.closest('[aria-hidden="true"]')).toBeNull();
  expect(
    [...mirror.querySelectorAll(".composer-inline-mention")].map((n) =>
      n.getAttribute("data-kind"),
    ),
  ).toEqual(["skills", "plugins", "apps"]);
  expect(mirror.querySelectorAll("svg")).toHaveLength(3);
  expect(editor().value).toBe(
    "甲" + iconSpace + "Review乙" + iconSpace + "Workspace Tools丙" + iconSpace + "Calendar丁",
  );
  const i = editor().value.indexOf("Tools") + 5;
  await focusAt(i);
  await typeDraft(editor().value.slice(0, i - 1) + editor().value.slice(i), i - 1);
  expect(editor().value).toBe("甲" + iconSpace + "Review乙丙" + iconSpace + "Calendar丁");
  expect(editor().selectionStart).toBe(editor().value.indexOf("丙"));
  expect(onChange).toHaveBeenLastCalledWith([initialRefs[0], initialRefs[2]]);
  await typeDraft("前" + editor().value, 1);
  expect(onChange).toHaveBeenLastCalledWith([
    { ...skill, draftOffset: 2 },
    { ...app, draftOffset: 4 },
  ]);
});

test("pasting a plain label over a selected plugin removes its handle", async () => {
  await render({ initialRefs: [plugin] });
  await focusAt(0);
  const field = editor();
  field.setSelectionRange(0, field.value.length);
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files: [], types: ["text/plain"], getData: () => plugin.name },
  });
  await act(async () => field.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(field.value).toBe(plugin.name);
  expect(onChange).toHaveBeenLastCalledWith([]);
  expect(host.querySelector(".composer-inline-mention")).toBeNull();
});

test("Shift+F10 removes the chosen resource without touching draft text or another reference", async () => {
  await render({ initialDraft: "unchanged", initialRefs: [skill, plugin] });
  const button = host.querySelector<HTMLButtonElement>(
    'button.composer-inline-mention[data-kind="skills"]',
  )!;
  await act(async () => {
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
    );
  });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role=menuitem][aria-label="移除"]')!.click(),
  );
  expect(onChange).toHaveBeenLastCalledWith([plugin]);
  expect(editor().value).toContain("unchanged");
  expect(onSend).not.toHaveBeenCalled();
});
