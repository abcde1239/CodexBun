// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { Composer, type ComposerCommand } from "../../src/features/composer/Composer";
import { KeyboardSafeAreaView } from "../../src/platform/KeyboardLayout";
import { ThreadOptions } from "../../src/features/conversation/ThreadControls";
import { ActivityRow, CommandRow } from "../../src/features/transcript/ToolRows";
import {
  mobileChatPromptLimit,
  type ChatOptions,
  type MobileChatAttachment,
} from "@codexbun/mobile-protocol/chats";
import type { ChatCache } from "../../src/infrastructure/storage/chatCache";
import type { DraftReference } from "../../src/features/resources/ResourceMention";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);

const { act, useImperativeHandle, useState } = desktop.react;
type Selection = { start: number; end: number };
type Input = {
  ref: import("react").Ref<{ setSelection: (start: number, end: number) => void }>;
  children: ReactNode;
  value?: string;
  multiline?: boolean;
  onFocus: () => void;
  onChangeText: (text: string) => void;
  onSelectionChange: (event: { nativeEvent: { selection: Selection } }) => void;
  onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => void;
  onTouchStart: (event: { nativeEvent: { pageX: number; pageY: number } }) => void;
  onTouchEnd: (event: { nativeEvent: { pageX: number; pageY: number } }) => void;
};
let input: Input;
let picker: { choose: (item: DraftReference, inline: boolean) => void; symbol: string } | undefined;
const setNativeSelection = vi.fn();
const dismissKeyboard = vi.fn();
const { copyPath } = vi.hoisted(() => ({ copyPath: vi.fn(async () => {}) }));
let closeModal: (() => void) | undefined;

const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("react-native", () => ({
  Platform: platform,
  KeyboardAvoidingView: ({
    children,
    behavior,
    enabled = true,
  }: {
    children?: ReactNode;
    behavior?: string;
    enabled?: boolean;
  }) => (
    <div data-keyboard={behavior} data-enabled={enabled}>
      {children}
    </div>
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SectionList: ({ ListHeaderComponent }: { ListHeaderComponent: ReactNode }) => (
    <div data-catalog>{ListHeaderComponent}</div>
  ),
  ScrollView: ({
    children,
    keyboardDismissMode,
    keyboardShouldPersistTaps,
  }: {
    children?: ReactNode;
    keyboardDismissMode?: string;
    keyboardShouldPersistTaps?: string;
  }) => (
    <div data-legacy data-dismiss={keyboardDismissMode} data-taps={keyboardShouldPersistTaps}>
      {children}
    </div>
  ),
  Text: ({ children, style }: { children?: ReactNode; style?: { fontFamily?: string } }) => (
    <span data-font={style?.fontFamily}>{children}</span>
  ),
  TextInput: (props: Input) => {
    input = props;
    useImperativeHandle(props.ref, () => ({ setSelection: setNativeSelection }));
    return <div data-editor>{props.value ?? props.children}</div>;
  },
  Pressable: ({ onPress }: { onPress: () => void }) => (
    <button aria-label="背景" onClick={onPress} />
  ),
  Keyboard: { dismiss: () => dismissKeyboard() },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../src/shared/ui/MotionPreferences", () => ({
  useReducedMotion: () => true,
  MotionModal: ({
    children,
    onRequestClose,
  }: {
    children?: ReactNode;
    onRequestClose: () => void;
  }) => {
    closeModal = onRequestClose;
    return <section role="dialog">{children}</section>;
  },
}));
vi.mock("../../src/shared/ui/Controls", () => ({
  ControlPressable: ({
    children,
    onPress,
    disabled,
    accessibilityRole,
    accessibilityLabel,
    accessibilityState,
  }: {
    children: ReactNode | ((p: { pressed: boolean }) => ReactNode);
    onPress?: () => void;
    disabled?: boolean;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    accessibilityState?: { expanded?: boolean; checked?: boolean };
  }) => (
    <button
      role={accessibilityRole}
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState?.expanded}
      aria-checked={accessibilityState?.checked}
      onClick={onPress}
      disabled={disabled}
    >
      {typeof children === "function" ? children({ pressed: false }) : children}
    </button>
  ),
  IconButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button aria-label={label} onClick={onPress} />
  ),
  Icon: () => null,
  usePalette: () => ({}),
}));
vi.mock("../../src/shared/clipboard", () => ({ copyMessage: copyPath }));
vi.mock("../../src/features/resources/ResourcePicker", async (load) => {
  const { ResourcePicker } =
    await load<typeof import("../../src/features/resources/ResourcePicker")>();
  return {
    ResourcePicker: (props: import("react").ComponentProps<typeof ResourcePicker>) => {
      picker = props;
      return <ResourcePicker {...props} />;
    },
  };
});
vi.mock("../../src/features/resources/ResourceMention", () => ({
  ResourceMention: ({ item }: { item: DraftReference }) => <span>{item.name}</span>,
}));
vi.mock("../../src/features/composer/composerResourceFont", () => ({
  useComposerResourceFont: () => font.family,
}));

const plugin = {
  kind: "plugins",
  name: "demo-plugin",
  handle: "opaque/invoke?fixture",
  browseHandle: "opaque/browse?fixture",
  presentation: { displayName: "示例插件" },
} as const;
const skill = { kind: "skills", name: "demo-skill", handle: "opaque/skill" } as const;
const app = { kind: "apps", name: "demo-app", handle: "opaque/app" } as const;
const cache = {
  // Hold the remote directory open to exercise local choices before it resolves.
  resources: () => new Promise(() => {}),
  subscribeResourceInvalidation: () => () => {},
  resourceEpoch: () => 0,
} as unknown as ChatCache;
const onOpen = vi.fn();
const font = vi.hoisted(() => ({ family: "CodexBunComposerIcons" as string | undefined }));
let host: HTMLDivElement;
let root: ReturnType<typeof desktop.dom.createRoot>;
let current: { draft: string; references: DraftReference[] };

function Fixture({
  initial,
  thread,
  registerReset,
  editing,
  withOptions,
  withAttachments,
  searchFiles,
  attachments,
  localCommands = [],
  running,
  onSend,
  sendDisabled,
}: {
  initial: string;
  thread: string;
  editing?: boolean;
  withOptions?: boolean;
  withAttachments?: boolean;
  searchFiles?: (query: string) => Promise<{ paths: string[] }>;
  attachments?: MobileChatAttachment[];
  localCommands?: readonly ComposerCommand[];
  running?: boolean;
  onSend?: () => void;
  sendDisabled?: boolean;
  registerReset?: (reset: () => void) => void;
}) {
  const [draft, onChange] = useState(initial);
  const [references, changeReferences] = useState<DraftReference[]>([]);
  registerReset?.(() => {
    onChange("");
    changeReferences([]);
  });
  const [options, change] = useState<ChatOptions>({});
  current = { draft, references };
  const renderComposer = (controls: ReactNode, commands?: readonly ComposerCommand[]) => (
    <Composer
      thread={thread}
      editLabels={editing ? { input: "Edit", send: "Resend" } : undefined}
      draft={draft}
      references={references}
      changeReferences={changeReferences}
      onChange={onChange}
      openResource={onOpen}
      cache={cache}
      controls={controls}
      commands={[...(commands ?? []), ...localCommands]}
      searchFiles={searchFiles}
      running={running}
      attachmentAccess="available"
      attachments={attachments}
      changeAttachments={withAttachments ? () => {} : undefined}
      disabled={sendDisabled ?? false}
      onSend={onSend ?? (() => {})}
    />
  );
  return withOptions ? (
    <ThreadOptions
      value={options}
      preference="read-only"
      permissionMode="read-only"
      permissionError=""
      permissionPending={false}
      choosePermission={() => {}}
      catalog={{ models: [{ id: "a", label: "Model A", efforts: ["high"] }], allowFull: false }}
      error=""
      retry={() => {}}
      change={change}
      disabled={false}
    >
      {renderComposer}
    </ThreadOptions>
  ) : (
    renderComposer(null)
  );
}

function mount(initial = "", props: Partial<import("react").ComponentProps<typeof Fixture>> = {}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  root = desktop.dom.createRoot(host);
  act(() => root.render(<Fixture initial={initial} thread="synthetic" {...props} />));
}
function select(start: number, end = start) {
  act(() => input.onSelectionChange({ nativeEvent: { selection: { start, end } } }));
}
function edit(text: string) {
  act(() => input.onChangeText(text));
}
const editorText = () => host.querySelector("[data-editor]")!.textContent;

afterEach(() => {
  act(() => root?.unmount());
  picker = undefined;
  closeModal = undefined;
  font.family = "CodexBunComposerIcons";
  platform.OS = "android";
  vi.clearAllMocks();
  vi.useRealTimers();
});

test.each(["ios", "android"])(
  "routes %s keyboard avoidance without duplicating the composer",
  (os) => {
    platform.OS = os;
    const initial = "A long draft\n".repeat(21);
    mount(initial);
    expect(host.querySelector("[data-keyboard]")).toBeNull();

    act(() => root.render(<Fixture initial={initial} thread="synthetic" editing />));
    expect(host.querySelectorAll("[data-editor]")).toHaveLength(1);
    expect(editorText()).toBe(initial);
    const scroll = host.querySelector('[data-keyboard="padding"] [data-dismiss="interactive"]');
    if (os === "ios") {
      expect(scroll?.getAttribute("data-taps")).toBe("handled");
      expect(scroll?.querySelector("[data-editor]")).toBeTruthy();
      expect(scroll?.querySelector('[aria-label="Resend"]')).toBeTruthy();
    } else {
      expect(host.querySelector("[data-keyboard]")).toBeNull();
    }
  },
);

test("enables the iOS shell avoider only when no screen owns avoidance", () => {
  platform.OS = "ios";
  mount();
  const render = (avoidKeyboard: boolean) =>
    act(() =>
      root.render(<KeyboardSafeAreaView avoidKeyboard={avoidKeyboard}>shell</KeyboardSafeAreaView>),
    );
  render(true);
  const shell = host.querySelector('[data-keyboard="padding"][data-enabled="true"]');
  expect(shell?.textContent).toBe("shell");
  render(false);
  expect(host.querySelector('[data-keyboard="padding"][data-enabled="false"]')).toBe(shell);
});

test("composer separates model and permission panels and resets effort for a different model", () => {
  const choosePermission = vi.fn();
  const initial = { model: "a", effort: "high" };
  let value: ChatOptions = {};
  function Options({ saved = "read-only" }: { saved?: "read-only" | "full-access" }) {
    const [options, change] = useState<ChatOptions>(initial);
    value = options;
    return (
      <ThreadOptions
        value={options}
        inherited={initial}
        grants={{ allowFull: false, otherModes: true }}
        preference={saved}
        permissionMode="read-only"
        permissionError=""
        permissionPending={false}
        choosePermission={choosePermission}
        catalog={{
          models: [
            { id: "a", label: "Model A", efforts: ["high"] },
            {
              id: "b",
              label: "Model B",
              efforts: ["low", "medium", "max", "ultra"],
              defaultEffort: "low",
            },
          ],
          allowFull: false,
        }}
        error=""
        retry={() => {}}
        change={change}
        disabled={false}
      />
    );
  }
  mount();
  act(() => root.render(<Options />));
  const dialog = () => host.querySelector('[role="dialog"]');
  function button(label: string, inside: ParentNode = host) {
    const result = Array.from(inside.querySelectorAll<HTMLButtonElement>("button")).find(
      (element) => (element.getAttribute("aria-label") ?? element.textContent) === label,
    );
    if (!result) throw new Error("Missing button: " + label);
    return result;
  }

  act(() => button("模型与推理强度").click());
  expect(dismissKeyboard).toHaveBeenCalledOnce();
  expect(dialog()?.textContent).toContain("选择模型");
  expect(dialog()?.textContent).not.toContain("跟随电脑会话");
  act(() => button("Model B", dialog()!).click());
  expect(value).toEqual({ model: "b" });
  act(() => button("推理强度", dialog()!).click());
  expect(dialog()?.textContent).toContain("推理强度");
  expect(dialog()?.textContent).toContain("低 · 模型默认");
  expect(dialog()?.textContent).not.toContain("自动");
  act(() => button("最高", dialog()!).click());
  expect(value).toEqual({ model: "b", effort: "max" });
  act(() => button("Ultra", dialog()!).click());
  expect(value).toEqual({ model: "b", effort: "ultra" });
  act(() => button("清除推理强度覆盖", dialog()!).click());
  expect(value).toEqual({ model: "b" });
  expect(dialog()?.textContent).toContain("选择模型");
  act(() => button("推理强度", dialog()!).click());
  act(() => button("中", dialog()!).click());
  expect(value).toEqual({ model: "b", effort: "medium" });
  act(() => closeModal?.());
  expect(dialog()?.textContent).toContain("选择模型");
  act(() => closeModal?.());
  expect(dialog()).toBeNull();

  act(() => button("发送权限").click());
  expect(dialog()?.textContent).not.toContain("Model B");
  expect(button("完全访问", dialog()!).disabled).toBe(true);
  act(() => button("请求批准", dialog()!).click());
  expect(choosePermission).toHaveBeenCalledExactlyOnceWith("request-approval");
  expect(value).toEqual({ model: "b", effort: "medium" });

  act(() => root.render(<Options saved="full-access" />));
  const preferred = dialog()?.querySelector<HTMLButtonElement>(
    'button[role="radio"][aria-checked="true"]',
  );
  expect(preferred?.textContent).toContain("完全访问");
  expect(preferred?.textContent).toContain("当前生效：只读");
  expect(preferred?.disabled).toBe(true);
});

test("image activity offers a preview only when the host supplies a file ticket", () => {
  const onFile = vi.fn();
  const image = {
    role: "activity",
    kind: "tool",
    toolType: "imageView",
    text: "查看图片",
    status: "completed",
  } as const;
  const preview = { href: "docs/image.png", ticket: "00000000-0000-0000-0000-000000000001" };
  mount();
  act(() => root.render(<ActivityRow item={image} onFile={onFile} />));
  expect(host.textContent).toContain("查看图片");
  const summary = host.querySelector("button")!;
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  act(() => summary.click());
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll("button")).toHaveLength(1);
  act(() =>
    root.render(<ActivityRow item={{ ...image, imagePreview: preview }} onFile={onFile} />),
  );
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="打开图片预览"]')!.click());
  expect(onFile).toHaveBeenCalledExactlyOnceWith(preview);
  act(() => summary.click());
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelectorAll("button")).toHaveLength(1);
});

test.each(["@", "@cOmPuTeR", "＠电脑操控"])(
  "Computer is selectable in the pending @ list for %s",
  (token) => {
    mount();
    act(() => input.onFocus());
    edit("查看 " + token);
    expect(current.references).toHaveLength(0);
    const button = host.querySelector<HTMLButtonElement>(
      '[data-catalog] [aria-label="选择电脑操控"]',
    );
    expect(button).not.toBeNull();
    act(() => button!.click());
    expect(current.references).toMatchObject([{ handle: "local-computer", draftOffset: 3 }]);
    expect(current.draft.trim()).toBe("查看");
    expect(host.querySelector("[data-catalog]")).toBeNull();
  },
);

test("the add menu offers Computer without opening a remote category", () => {
  mount();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="添加资源"]')!.click());
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="选择电脑操控"]')!.click());
  expect(current.references).toMatchObject([{ handle: "local-computer", draftOffset: 0 }]);
});

test("the active multiline Composer renders a font icon beside the explicit name and keeps typing in the editor", () => {
  mount("🙂 前 \n后");
  act(() => input.onFocus());
  select(5);
  edit("🙂 前 @demo\n后");
  expect(picker?.symbol).toBe("@");
  act(() => picker!.choose(plugin, true));

  expect(input.multiline).toBe(true);
  expect(input.value).toBeUndefined(); // RN forbids value together with attributed children.
  expect(host.querySelector("[data-editor] [data-font=CodexBunComposerIcons]")?.textContent).toBe(
    "⌁",
  );
  expect(editorText()).toBe("🙂 前 ⌁\u00a0示例插件\n后");
  expect(host.querySelector("[data-legacy]")).toBeNull();
  expect(current).toEqual({ draft: "🙂 前 \n后", references: [{ ...plugin, draftOffset: 5 }] });

  const selectedEnd = editorText().indexOf("\n");
  select(selectedEnd);
  edit(editorText().replace("\n", " continued\n"));
  expect(current.draft).toBe("🙂 前  continued\n后");
  expect(current.references[0]).toEqual({ ...plugin, draftOffset: 5 });

  select(0);
  edit("文字" + editorText());
  expect(current.references[0]).toEqual({ ...plugin, draftOffset: 7 });
  expect(editorText()).toBe("文字🙂 前 ⌁\u00a0示例插件 continued\n后");
});

test("tapping a reference uses the browse handle, accessibility removes it, and pasted text stays literal", () => {
  vi.useFakeTimers();
  mount("@demo");
  act(() => input.onFocus());
  select(5);
  act(() => picker!.choose(plugin, true));

  const touch = { nativeEvent: { pageX: 12, pageY: 30 } };
  act(() => input.onTouchStart(touch));
  act(() => input.onTouchEnd(touch));
  select(2);
  act(() => {
    vi.advanceTimersByTime(55);
  });
  expect(onOpen).toHaveBeenCalledWith(plugin.browseHandle);

  act(() =>
    input.onAccessibilityAction({ nativeEvent: { actionName: `remove:${plugin.handle}` } }),
  );
  expect(current).toEqual({ draft: "", references: [] });
  edit("⌁\u00a0示例插件 @demo $demo-skill");
  expect(current.references).toEqual([]);
  expect(input.value).toBe("⌁\u00a0示例插件 @demo $demo-skill");
  expect(host.querySelector("[data-font]")).toBeNull();
});

test("range replacement deletes the whole touched span and preserves an adjacent handle at the same UTF-16 offset", () => {
  mount("🙂 $");
  act(() => input.onFocus());
  select(4);
  expect(picker?.symbol).toBe("$");
  act(() => picker!.choose(skill, true));
  edit(editorText() + "@");
  expect(picker?.symbol).toBe("@");
  act(() => picker!.choose(app, true));
  expect(current.references.map(({ handle, draftOffset }) => [handle, draftOffset])).toEqual([
    [skill.handle, 3],
    [app.handle, 3],
  ]);

  const skillStart = editorText().indexOf("✦");
  select(skillStart + 2, skillStart + 5);
  const before = editorText();
  edit(before.slice(0, skillStart + 2) + "句" + before.slice(skillStart + 5));
  expect(current).toEqual({ draft: "🙂 句", references: [{ ...app, draftOffset: 4 }] });
  expect(editorText()).toBe("🙂 句▦\u00a0Demo-app");

  const end = editorText().length;
  select(end);
  edit(editorText().slice(0, -1));
  expect(current).toEqual({ draft: "🙂 句", references: [] });
  expect(input.value).toBe("🙂 句");
});

test("slash uses model and reasoning controls and replaces only the active command", () => {
  mount("🙂 @demo\n  /Mo later", { withOptions: true });
  act(() => input.onFocus());
  select("🙂 @demo".length);
  act(() => picker!.choose(plugin, true));
  select(editorText().indexOf(" later"));
  expect(host.querySelector('[aria-label="/reasoning"]')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="/model"]')!.click());
  expect(current.draft).toBe("🙂 \n   later");
  expect(current.references).toEqual([{ ...plugin, draftOffset: 3 }]);
  const dialog = () => host.querySelector('[role="dialog"]');
  expect(dialog()?.textContent).toContain("选择模型");
  act(() =>
    Array.from(dialog()!.querySelectorAll("button"))
      .find((row) => row.textContent === "Model A")!
      .click(),
  );
  act(() => closeModal!());

  select(editorText().length);
  edit(editorText() + "\n/");
  expect(
    Array.from(host.querySelectorAll('button[aria-label^="/"]'), (row) =>
      row.getAttribute("aria-label"),
    ),
  ).toEqual(["/model", "/reasoning"]);
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="/reasoning"]')!.click());
  expect(dialog()?.textContent).toContain("推理强度");
  expect(dialog()?.textContent).not.toContain("选择模型");
  act(() =>
    Array.from(dialog()!.querySelectorAll("button"))
      .find((row) => row.textContent === "高")!
      .click(),
  );
  expect(dialog()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
    "高",
  );
  expect(current.draft).toBe("🙂 \n   later\n");
});

test("inline slashes are literal and attachment actions stay under the add menu", () => {
  mount("x /model", { withOptions: true, withAttachments: true });
  act(() => input.onFocus());
  select(8);
  expect(host.querySelector('[aria-label="/model"]')).toBeNull();
  select(0, 8);
  edit("/");
  expect(host.querySelector('[aria-label="/model"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="/reasoning"]')).toBeNull();
  expect(host.querySelector('[aria-label="添加照片和文件"]')).toBeNull();
  expect(host.querySelector('[aria-label="粘贴图片"]')).toBeNull();
  expect(host.querySelector('[aria-label="选择技能"]')).toBeNull();
  expect(host.querySelector('[aria-label="选择插件"]')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="添加附件或资源"]')!.click());
  expect(host.querySelector<HTMLButtonElement>('[aria-label="添加照片和文件"]')?.disabled).toBe(
    false,
  );
  expect(host.querySelector<HTMLButtonElement>('[aria-label="粘贴图片"]')?.disabled).toBe(false);
  expect(host.querySelector('[aria-label="选择电脑操控"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="/model"]')).toBeNull();
  expect(current.draft).toBe("/");
});

test("Send handles exact model and reasoning commands locally even with a retained attachment", () => {
  const onSend = vi.fn();
  mount("  /MoDeL ", {
    withOptions: true,
    withAttachments: true,
    attachments: [{ name: "notes.txt", mimeType: "text/plain", base64: "YQ==" }],
    sendDisabled: true,
    onSend,
  });
  const action = (name: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="运行 /${name}"]`)!;
  const dialog = () => host.querySelector('[role="dialog"]');
  expect(action("model").disabled).toBe(false);
  act(() => action("model").click());
  expect(dialog()?.textContent).toContain("选择模型");
  expect(current.draft).toBe("");
  expect(host.querySelector('[aria-label="预览 notes.txt"]')).not.toBeNull();
  act(() =>
    Array.from(dialog()!.querySelectorAll("button"))
      .find((row) => row.textContent === "Model A")!
      .click(),
  );
  act(() => closeModal!());
  edit("/reasoning");
  act(() => action("reasoning").click());
  expect(dialog()?.textContent).toContain("推理强度");
  expect(current.draft).toBe("");
  expect(host.querySelector('[aria-label="预览 notes.txt"]')).not.toBeNull();
  expect(onSend).not.toHaveBeenCalled();
});

test.each(["status", "pin", "archive", "rename"])(
  "keeps an exact /%s draft local when no handler is present",
  (name) => {
    const onSend = vi.fn();
    const initial = `  /${name.toUpperCase()} `;
    mount(initial, { onSend });
    const action = host.querySelector<HTMLButtonElement>(`button[aria-label="运行 /${name}"]`)!;
    expect(action.disabled).toBe(true);
    act(() => action.click());
    expect(current.draft).toBe(initial);
    expect(onSend).not.toHaveBeenCalled();
  },
);

test.each(["suggestion", "submit"])(
  "a refused standalone %s preserves the draft before an accepted retry",
  (route) => {
    const run = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const onSend = vi.fn();
    const draft = route === "suggestion" ? "  /st " : "  /status ";
    mount(draft, {
      localCommands: [{ name: "status", label: "会话状态", icon: "layers", standalone: true, run }],
      onSend,
    });
    act(() => input.onFocus());
    select(draft.length - 1);
    const action = () =>
      host.querySelector<HTMLButtonElement>(
        `button[aria-label="${route === "suggestion" ? "/status" : "运行 /status"}"]`,
      )!;
    act(() => action().click());
    expect(current.draft).toBe(draft);
    act(() => action().click());
    expect(current.draft).toBe("");
    expect(run).toHaveBeenCalledTimes(2);
    expect(onSend).not.toHaveBeenCalled();
  },
);

test.each([
  { draft: "/status", attachment: true, running: false, caret: 7 },
  { draft: "/status", attachment: false, running: true, caret: 7 },
  { draft: "question\n/status", attachment: false, running: false, caret: 16 },
  { draft: "/status question", attachment: false, running: false, caret: 7 },
])(
  "does not offer standalone actions with attachments, a turn, or body text: $draft",
  ({ draft, attachment, running, caret }) => {
    const run = vi.fn();
    const onSend = vi.fn();
    mount(draft, {
      attachments: attachment
        ? [{ name: "notes.txt", mimeType: "text/plain", base64: "YQ==" }]
        : [],
      running,
      localCommands: [{ name: "status", label: "会话状态", icon: "layers", standalone: true, run }],
      onSend,
    });
    act(() => input.onFocus());
    select(caret);
    expect(host.querySelector('[aria-label="/status"]')).toBeNull();
    const action = host.querySelector<HTMLButtonElement>('[aria-label="运行 /status"]');
    if (attachment || running) {
      expect(action?.disabled).toBe(true);
      act(() => action!.click());
      expect(onSend).not.toHaveBeenCalled();
    } else {
      expect(action).toBeNull();
      act(() => host.querySelector<HTMLButtonElement>('[aria-label="发送文字"]')!.click());
      expect(onSend).toHaveBeenCalledOnce();
    }
    expect(run).not.toHaveBeenCalled();
    expect(current.draft).toBe(draft);
  },
);

test("a span does not manufacture a slash command line boundary", () => {
  mount("@demo", { withOptions: true });
  act(() => input.onFocus());
  select(5);
  act(() => picker!.choose(plugin, true));
  edit(editorText() + "/model");
  expect(host.querySelector('[aria-label="/model"]')).toBeNull();
  edit(editorText().replace("/model", " /model"));
  select(editorText().length);
  expect(host.querySelector('[aria-label="/model"]')).toBeNull();
  edit(editorText().replace(" /model", "\n /model"));
  select(editorText().length);
  expect(host.querySelector('[aria-label="/model"]')).not.toBeNull();
});

// The first case mirrors desktop's composer-add-menu test for direct @ filename lookup.
test.each([
  {
    draft: "前 ＠my 后",
    tokenEnd: "前 ＠my".length,
    path: "docs/my file.md",
    expected: '前 "docs/my file.md" 后',
    query: "my",
  },
  {
    draft: "前＠.\\docs\\read",
    tokenEnd: "前＠.\\docs\\read".length,
    path: "docs/read.md",
    expected: '前 "docs/read.md" ',
    query: "docs/read",
  },
])(
  "inserts a project file with desktop quoting and boundary spacing: $draft",
  async ({ draft, tokenEnd, path, expected, query }) => {
    vi.useFakeTimers();
    const searchFiles = vi.fn(async () => ({ paths: [path] }));
    mount(draft, { searchFiles });
    act(() => input.onFocus());
    select(tokenEnd);
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(searchFiles).toHaveBeenCalledExactlyOnceWith(query);
    act(() =>
      host.querySelector<HTMLButtonElement>('button[aria-label^="插入文件路径 "]')!.click(),
    );
    expect(current).toEqual({ draft: expected, references: [] });
    expect(setNativeSelection).toHaveBeenLastCalledWith(
      expected.length - (draft.length - tokenEnd),
      expected.length - (draft.length - tokenEnd),
    );
  },
);

const pathChip = (path: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="查看项目文件路径 ${path}"]`);

async function chooseFile(path: string) {
  await act(async () => vi.advanceTimersByTimeAsync(300));
  act(() =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="插入文件路径 ${path}"]`)!.click(),
  );
}

test("an explicit project path opens the existing path popover without changing the prompt", async () => {
  vi.useFakeTimers();
  const path = "src/a.ts";
  mount("@a old", { searchFiles: vi.fn(async () => ({ paths: [path] })) });
  act(() => input.onFocus());
  select(2);
  await chooseFile(path);
  expect(current).toEqual({ draft: '"src/a.ts" old', references: [] });
  act(() => pathChip(path)!.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toBe(path);
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="复制文件路径"]')!.click());
  expect(copyPath).toHaveBeenLastCalledWith(path);
  expect(host.querySelector('[role="dialog"]')).toBeNull();

  // An edit before the marker shifts it. A full replacement removes the marker even
  // though the native text diff could preserve the entire path as a shared prefix.
  select(0);
  edit(`前 ${current.draft}`);
  expect(pathChip(path)).not.toBeNull();
  select(0, current.draft.length);
  edit(current.draft.replace(/old$/, "new"));
  expect(current.draft).toBe('前 "src/a.ts" new');
  expect(pathChip(path)).toBeNull();

  select(0, current.draft.length);
  edit("@a");
  await chooseFile(path);
  select(0, current.draft.length);
  edit(current.draft);
  expect(current.draft).toBe('"src/a.ts" ');
  expect(pathChip(path)).toBeNull();

  select(0, current.draft.length);
  edit("@a");
  await chooseFile(path);
  select(0, current.draft.length);
  edit("");
  expect(current.draft).toBe("");
  expect(pathChip(path)).toBeNull();
  edit('"src/a.ts"');
  expect(pathChip(path)).toBeNull();
});

test("file markers coexist with inline resources, and access loss or switching threads clears the path UI", async () => {
  vi.useFakeTimers();
  const path = "src/a.ts";
  const searchFiles = vi.fn(async () => ({ paths: [path] }));
  mount("@demo", { searchFiles });
  act(() => input.onFocus());
  select(5);
  act(() => picker!.choose(plugin, true));
  const span = editorText()!;
  select(span.length);
  edit(`${span} @a`);
  await chooseFile(path);
  expect(current.draft).toBe(' "src/a.ts" ');
  expect(current.references).toMatchObject([{ handle: plugin.handle, draftOffset: 0 }]);
  act(() => pathChip(path)!.click());
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  act(() => root.render(<Fixture initial="" thread="synthetic" />));
  expect(pathChip(path)).toBeNull();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  act(() => root.render(<Fixture initial="" thread="synthetic" searchFiles={searchFiles} />));
  expect(pathChip(path)).toBeNull();

  select(span.length, editorText()!.length);
  edit(`${span} @a`);
  await chooseFile(path);
  expect(pathChip(path)).not.toBeNull();
  act(() => pathChip(path)!.click());
  act(() => root.render(<Fixture initial="" thread="next" searchFiles={searchFiles} />));
  expect(pathChip(path)).toBeNull();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(current.draft).toBe(' "src/a.ts" ');
});

test("debounces @ file searches, coalesces slow requests, and limits fresh results", async () => {
  vi.useFakeTimers();
  const old = Promise.withResolvers<{ paths: string[] }>();
  const latest = Promise.withResolvers<{ paths: string[] }>();
  const searchFiles = vi.fn((query: string) => (query === "read" ? old.promise : latest.promise));
  mount("", { searchFiles });
  act(() => input.onFocus());
  edit("Check @r");
  await act(async () => vi.advanceTimersByTimeAsync(200));
  edit("Check @read");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(searchFiles.mock.calls).toEqual([["read"]]);
  edit("Check @readm");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  edit("Check @readme");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(searchFiles.mock.calls).toEqual([["read"]]);
  await act(async () => old.resolve({ paths: ["stale.md"] }));
  expect(searchFiles.mock.calls).toEqual([["read"], ["readme"]]);
  expect(host.textContent).not.toContain("stale.md");
  const paths = ["docs/Read me.md", ...Array.from({ length: 12 }, (_, i) => `docs/readme${i}.md`)];
  await act(async () => latest.resolve({ paths }));
  const fileChoices = () => host.querySelectorAll('button[aria-label^="插入文件路径 "]');
  expect(fileChoices()).toHaveLength(12);
  act(() => (fileChoices()[0] as HTMLButtonElement).click());
  expect(current).toEqual({ draft: 'Check "docs/Read me.md" ', references: [] });
  expect(host.querySelector("[data-catalog]")).toBeNull();
});

test("dismissal cancels a queued file search rather than dispatching it later", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<{ paths: string[] }>();
  const searchFiles = vi.fn(() => pending.promise);
  mount("", { searchFiles });
  act(() => input.onFocus());
  edit("@first");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  edit("@next");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  select(0, 1);
  await act(async () => pending.resolve({ paths: ["old.md"] }));
  expect(searchFiles).toHaveBeenCalledExactlyOnceWith("first");
  expect(host.querySelector("[data-catalog]")).toBeNull();
});

test("a file result that would exceed the draft limit is shown but disabled", async () => {
  vi.useFakeTimers();
  const draft = "a".repeat(mobileChatPromptLimit - 4) + " @x";
  const searchFiles = vi.fn(async () => ({ paths: ["src/x.ts"] }));
  mount(draft, { searchFiles });
  act(() => input.onFocus());
  select(draft.length);
  await act(async () => vi.advanceTimersByTimeAsync(300));
  const result = host.querySelector<HTMLButtonElement>(
    'button[aria-label="插入文件路径 src/x.ts"]',
  )!;
  expect(result.disabled).toBe(true);
  act(() => result.click());
  expect(current).toEqual({ draft, references: [] });
});

test("file lookup failure and a late reply from another thread leave @ resources usable", async () => {
  vi.useFakeTimers();
  const beforeSwitch = Promise.withResolvers<{ paths: string[] }>();
  const searchFiles = vi.fn(() => beforeSwitch.promise);
  mount("", { searchFiles });
  act(() => input.onFocus());
  edit("@old");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(searchFiles).toHaveBeenCalledExactlyOnceWith("old");

  const unavailableSearch = vi.fn(async () => {
    throw new Error("404");
  });
  act(() =>
    root.render(<Fixture key="next" initial="" thread="next" searchFiles={unavailableSearch} />),
  );
  act(() => input.onFocus());
  edit("@co");
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(unavailableSearch).toHaveBeenCalledExactlyOnceWith("co");
  await act(async () => beforeSwitch.resolve({ paths: ["old-thread.md"] }));
  expect(host.textContent).not.toContain("old-thread.md");
  expect(host.textContent).not.toContain("404");
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="选择电脑操控"]')!.click());
  expect(current.references).toMatchObject([{ handle: "local-computer", draftOffset: 0 }]);
});

test("an external draft clear removes the spans and a missing font keeps a readable editor", () => {
  font.family = undefined;
  mount();
  let reset!: () => void;
  act(() =>
    root.render(
      <Fixture
        initial=""
        thread="synthetic"
        registerReset={(callback) => {
          reset = callback;
        }}
      />,
    ),
  );
  act(() => input.onFocus());
  edit("$demo");
  act(() => picker!.choose(skill, true));
  expect(editorText()).toBe("✦\u00a0Demo-skill");
  expect(host.querySelector("[data-font]")).toBeNull();
  act(reset);
  expect(input.value).toBe("");
  expect(current.references).toEqual([]);
  select(0);
  edit("fresh");
  expect(current).toEqual({ draft: "fresh", references: [] });
});

test("command details only mount on demand and keep long failure output accessible", () => {
  mount();
  const card = {
    id: "failed",
    command: "git status",
    output: "line\n".repeat(14) + "last detail",
    status: "failed" as const,
    exitCode: 2,
  };
  act(() => root.render(<CommandRow card={card} pending={false} />));
  const summary = host.querySelector("button")!;
  expect(summary.textContent).toContain("git status");
  expect(summary.textContent).not.toContain("失败");
  expect(host.textContent).not.toContain("line");
  act(() => summary.click());
  expect(host.textContent).toContain("退出码 2");
  expect(host.textContent).not.toContain("last detail");
  const more = host.querySelectorAll("button")[1];
  act(() => more.click());
  expect(host.textContent).toContain("last detail");
  act(() => more.click());
  expect(host.textContent).not.toContain("last detail");
  act(() => summary.click());
  expect(host.textContent).not.toContain("退出码");
});
