// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "../../src/features/composer/Composer";
import { KeyboardSafeAreaView } from "../../src/platform/KeyboardLayout";
import { ThreadOptions } from "../../src/features/conversation/ThreadControls";
import { ActivityRow, CommandRow } from "../../src/features/transcript/ToolRows";
import type { ChatOptions } from "@codexbun/mobile-protocol/chats";
import type { ChatCache } from "../../src/infrastructure/storage/chatCache";
import type { DraftReference } from "../../src/features/resources/ResourceMention";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);

const { useImperativeHandle, useState } = desktop.react;
function act(callback: () => void) {
  desktop.react.act(callback);
}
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
}: {
  initial: string;
  thread: string;
  editing?: boolean;
  registerReset?: (reset: () => void) => void;
}) {
  const [draft, onChange] = useState(initial);
  const [references, changeReferences] = useState<DraftReference[]>([]);
  registerReset?.(() => {
    onChange("");
    changeReferences([]);
  });
  current = { draft, references };
  return (
    <Composer
      thread={thread}
      editLabels={editing ? { input: "Edit", send: "Resend" } : undefined}
      draft={draft}
      references={references}
      changeReferences={changeReferences}
      onChange={onChange}
      openResource={onOpen}
      cache={cache}
      controls={null}
      disabled={false}
      onSend={() => {}}
    />
  );
}

function mount(initial = "") {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  root = desktop.dom.createRoot(host);
  act(() => root.render(<Fixture initial={initial} thread="synthetic" />));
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
  act(() => vi.advanceTimersByTime(55));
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

test("slash commands stay local and open the requested picker without inserting a skill", () => {
  mount("x /skills");
  act(() => input.onFocus());
  select(9);
  expect(host.querySelector("[data-catalog]")).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="选择技能"]')!.click());
  expect(picker?.symbol).toBe("$");
  expect(editorText()).toBe("x ");
  expect(current.references).toEqual([]);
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
