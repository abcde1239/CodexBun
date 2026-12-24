// @vitest-environment jsdom
import type { ComponentProps, ReactNode, Ref } from "react";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  sendNotDispatched,
  sendRejectionHeader,
  type ChatCatalog,
  type ChatEntry,
  type ChatOptions,
  type MobileChatAttachment,
  type Progress,
  type TimelineLine,
} from "@codexbun/mobile-protocol/chats";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";
import type { DraftReference } from "../../src/features/resources/ResourceMention";
import { Projects } from "../../src/features/projects/Projects";
import { copyMessage } from "../../src/shared/clipboard";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);
const { act, useImperativeHandle } = desktop.react;
const wallNow = performance.now.bind(performance);
type Selection = { start: number; end: number };
type InputProps = {
  accessibilityLabel: string;
  placeholder?: string;
  children?: ReactNode;
  value?: string;
  ref?: Ref<{ setSelection: typeof setNativeSelection }>;
  onChangeText: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onSelectionChange?: (event: { nativeEvent: { selection: Selection } }) => void;
};
type ScrollEvent = {
  nativeEvent: {
    contentOffset: { y: number };
    contentSize: { height: number };
    layoutMeasurement: { height: number };
  };
};
type ScrollProps = {
  children: ReactNode;
  ref: Ref<{ scrollToEnd: typeof scrollToEnd }>;
  onScroll?: (event: ScrollEvent) => void;
  onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void;
  onContentSizeChange: (width: number, height: number) => void;
};
type PressProps = {
  label?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityState?: { expanded?: boolean; busy?: boolean; checked?: boolean };
  accessibilityRole?: string;
  children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
};
const inputs = new Map<string, InputProps>();
let picker:
  | { localChoice?: ReactNode; choose: (item: DraftReference, inline: boolean) => void }
  | undefined;
let transcript: ScrollProps;
const setNativeSelection = vi.fn();
const scrollToEnd = vi.fn();
let measureTranscript = false;
let groupRenders = 0;
let messageRenders = 0;
let commandRenders = 0;

function Press({
  label,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  accessibilityRole,
  disabled,
  onPress,
  children,
}: PressProps) {
  return (
    <button
      aria-label={accessibilityLabel ?? label}
      data-accessibility-hint={accessibilityHint}
      aria-expanded={accessibilityState?.expanded}
      aria-busy={accessibilityState?.busy}
      aria-checked={accessibilityState?.checked}
      role={accessibilityRole}
      disabled={disabled}
      onClick={onPress}
    >
      {label ?? (typeof children === "function" ? children({ pressed: false }) : children)}
    </button>
  );
}
function Box({
  children,
  style,
  testID,
  accessibilityLabel,
}: {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const { gap, alignSelf, backgroundColor, maxWidth, borderRadius } = Object.assign(
    {},
    ...[style].flat(),
  ) as ViewStyle;
  if (measureTranscript && gap === 6 && Object.keys(style ?? {}).length === 1) groupRenders++;
  return (
    <div
      data-testid={testID}
      aria-label={accessibilityLabel}
      style={{
        alignSelf,
        backgroundColor: typeof backgroundColor === "string" ? backgroundColor : undefined,
        maxWidth:
          typeof maxWidth === "string" || typeof maxWidth === "number" ? maxWidth : undefined,
        borderRadius: typeof borderRadius === "number" ? borderRadius : undefined,
      }}
    >
      {children}
    </div>
  );
}
vi.mock("expo-image", async () => ({ Image: (await import("react-native")).Image }));
const { openWebUrl, platform, showToast } = vi.hoisted(() => ({
  openWebUrl: vi.fn().mockResolvedValue(undefined),
  platform: { OS: "android" },
  showToast: vi.fn(),
}));
vi.mock("react-native", () => ({
  Alert: { alert: confirmAlert },
  Platform: platform,
  Pressable: Press,
  ToastAndroid: { show: showToast, SHORT: 0 },
  Linking: { openURL: openWebUrl },
  View: Box,
  ActivityIndicator: ({ accessibilityLabel }: { accessibilityLabel: string }) => (
    <div role="progressbar" aria-label={accessibilityLabel} />
  ),
  Image: ({
    source,
    accessibilityLabel,
  }: {
    source: { uri: string };
    accessibilityLabel?: string;
  }) => <img src={source.uri} alt={accessibilityLabel ?? ""} />,
  Text: ({
    accessibilityLabel,
    children,
    onPress,
    selectable,
    style,
  }: {
    selectable?: boolean;
    accessibilityLabel?: string;
    children?: ReactNode;
    onPress?: () => void;
    style?: StyleProp<TextStyle>;
  }) => {
    const { color, fontWeight } = Object.assign({}, ...[style].flat()) as TextStyle;
    return onPress ? (
      <button onClick={onPress}>{children}</button>
    ) : (
      <div
        aria-label={accessibilityLabel}
        data-selectable={selectable}
        style={{ color: typeof color === "string" ? color : undefined, fontWeight }}
      >
        {children}
      </div>
    );
  },
  TextInput: (props: InputProps) => {
    inputs.set(props.accessibilityLabel, props);
    useImperativeHandle(props.ref, () => ({ setSelection: setNativeSelection }));
    return <div data-input={props.accessibilityLabel}>{props.value ?? props.children}</div>;
  },
  FlatList: (
    props: ScrollProps & {
      data: ChatEntry[];
      renderItem: (row: { item: ChatEntry; index: number }) => ReactNode;
      ListHeaderComponent: ReactNode;
      ListFooterComponent?: ReactNode;
      ListEmptyComponent: ReactNode;
      keyExtractor?: (item: ChatEntry, index: number) => string;
    },
  ) => {
    const {
      data,
      renderItem,
      ListHeaderComponent,
      ListFooterComponent,
      ListEmptyComponent,
      keyExtractor,
    } = props;
    useImperativeHandle(props.ref, () => ({ scrollToEnd }));
    if (props.onScroll) transcript = props;
    return (
      <div data-transcript={props.onScroll ? "true" : undefined}>
        {ListHeaderComponent}
        {data.length
          ? data.map((item, index) => (
              <div key={keyExtractor?.(item, index) ?? item.id}>{renderItem({ item, index })}</div>
            ))
          : ListEmptyComponent}
        {ListFooterComponent}
      </div>
    );
  },
  ScrollView: (props: ScrollProps) => {
    useImperativeHandle(props.ref, () => ({ scrollToEnd }));
    if (props.onScroll) transcript = props;
    return <div data-transcript={props.onScroll ? "true" : undefined}>{props.children}</div>;
  },
  KeyboardAvoidingView: Box,
  Keyboard: { dismiss: () => {} },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  StyleSheet: { create: (value: unknown) => value, absoluteFill: {}, hairlineWidth: 1 },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: Box,
  useSafeAreaInsets: () => ({ top: 0 }),
}));
vi.mock("../../src/shared/ui/Controls", () => ({
  Action: Press,
  ControlPressable: Press,
  Icon: () => null,
  IconButton: Press,
  ListRow: Press,
  Header: ({
    activity,
    title,
    back,
    directory,
    refreshBusy,
    refresh,
  }: {
    title: string;
    activity?: ReactNode;
    back?: () => void;
    directory?: () => void;
    refresh?: () => void;
    refreshBusy?: boolean;
  }) => (
    <header data-refreshing={!!refreshBusy}>
      {activity}
      {title}
      {back && <Press label="返回" onPress={back} />}
      {directory && <Press label="打开会话目录" onPress={directory} />}
      {refresh && <Press label="刷新会话" onPress={refresh} />}
    </header>
  ),
  usePalette: () => ({ bubble: "#f2f2f3", soft: "#626675", ink: "#20201f" }),
}));
vi.mock("../../src/shared/ui/MotionPreferences", () => ({
  PageTransition: ({ children }: { children: ReactNode }) => children,
  MotionModal: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? <section role="dialog">{children}</section> : null,
}));
vi.mock("../../src/shared/ui/LoadingSkeleton", () => ({ LoadingSkeleton: () => null }));
vi.mock("../../src/features/resources/ResourcePreview", () => ({ ResourcePreview: () => null }));
vi.mock("../../src/features/resources/LinkedFilePreview", () => ({
  LinkedFilePreview: ({ link }: { link: { ticket: string } }) => (
    <div data-file-preview={link.ticket} />
  ),
}));
vi.mock("../../src/features/composer/composerResourceFont", () => ({
  useComposerResourceFont: () => undefined,
}));
vi.mock("../../src/features/resources/ResourcePicker", () => ({
  ResourcePicker: (props: NonNullable<typeof picker>) => {
    picker = props;
    return props.localChoice ?? null;
  },
}));
vi.mock("../../src/features/resources/ResourceMention", () => {
  const ResourceDirectory = desktop.react.createContext<{ open?: (handle: string) => void }>({});
  return {
    ResourceDirectory,
    ResourceMention: ({ item }: { item: DraftReference }) => {
      const { open } = desktop.react.useContext(ResourceDirectory);
      return (
        <span data-reference={item.name} data-browse={!!open}>
          {item.name}
        </span>
      );
    },
  };
});
vi.mock("../../src/features/transcript/ToolRows", () => ({
  ActivityRow: ({ item }: { item: Extract<TimelineLine, { role: "activity" }> }) => (
    <div>{item.text}</div>
  ),
  CommandRow: ({
    card,
    pending,
  }: {
    card: Extract<TimelineLine, { role: "command" }>;
    pending: boolean;
  }) => {
    if (measureTranscript) commandRenders++;
    return (
      <div data-command={card.id} data-pending={pending}>
        {card.output}
      </div>
    );
  },
}));
vi.mock("../../src/features/conversation/ThreadControls", () => ({
  ThreadOptions: ({
    inherited,
    permissionMode,
    value,
    catalog,
    change,
    children,
  }: {
    inherited?: { model: string; effort?: string };
    permissionMode: string;
    value: ChatOptions;
    catalog?: ChatCatalog;
    change: (options: Pick<ChatOptions, "model" | "effort">) => void;
    children?: import("../../src/features/composer/Composer").RenderComposer;
  }) => {
    const controls = (
      <div
        data-model={value.model ?? inherited?.model}
        data-override={value.model}
        data-effort={inherited?.effort}
        data-mode={permissionMode}
      >
        {catalog?.models.map(({ id, label }) => (
          <Press key={id} label={label} onPress={() => change({ model: id })} />
        ))}
      </div>
    );
    return children ? children(controls, []) : controls;
  },
}));
vi.mock("../../src/features/approvals/PendingApprovals", () => ({
  PendingApprovals: () => <section data-approval-panel />,
}));
vi.mock("../../src/shared/clipboard", () => ({ copyMessage: vi.fn() }));
vi.mock("../../src/features/transcript/ChatMessage", async (load) => {
  const { ChatMessage } = await load<typeof import("../../src/features/transcript/ChatMessage")>();
  return {
    ChatMessage: desktop.react.memo((props: import("react").ComponentProps<typeof ChatMessage>) => {
      if (measureTranscript) messageRenders++;
      return (
        <div data-message={props.user ? "user" : "assistant"} aria-label={props.text}>
          <ChatMessage {...props} />
        </div>
      );
    }),
  };
});
vi.mock("../../src/features/conversation/ResponseStatus", () => ({
  ResponseStatus: ({ status, label }: { status: Progress["status"]; label?: string }) => (
    <div>
      {label ?? ({ failed: "回复失败", completed: "回复已完成" } as Record<string, string>)[status]}
    </div>
  ),
}));

const { storage } = vi.hoisted(() => ({ storage: new Map<string, string>() }));
const pickAttachments =
  vi.fn<(current: MobileChatAttachment[]) => Promise<{ items: MobileChatAttachment[] }>>();
const pasteImage =
  vi.fn<(current: MobileChatAttachment[]) => Promise<{ items: MobileChatAttachment[] }>>();
vi.mock("../../src/features/composer/composerAttachments", () => ({
  pickComposerAttachments: pickAttachments,
  pasteComposerImage: pasteImage,
}));
let writeReceipt: (slot: string, value: string) => Promise<void>;
let deleteReceipt: (slot: string) => Promise<void>;
const confirmAlert = vi.hoisted(() =>
  vi.fn<
    (title: string, message: string, buttons: { text: string; onPress?: () => void }[]) => void
  >(),
);
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (slot: string) => storage.get(slot),
  setItemAsync: async (slot: string, value: string) => {
    if (slot.startsWith("codexbun.op.")) await writeReceipt(slot, value);
    else storage.set(slot, value);
  },
  deleteItemAsync: async (slot: string) => {
    if (slot.startsWith("codexbun.op.")) await deleteReceipt(slot);
    else storage.delete(slot);
  },
}));

class Socket {
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  frames: unknown[] = [];
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send(frame: string) {
    this.frames.push(JSON.parse(frame));
  }
  close() {
    this.onclose?.({ code: 1000 });
  }
  deliver(value: Progress & { submissionRejected?: true }) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}
const binding = { origin: "https://android-fixture.test", token: "synthetic" };
const otherBinding = { ...binding, token: "other-synthetic" };
const project = { id: "project", name: "Synthetic project", threads: [] };
const otherProject = { id: "other-project", name: "Other synthetic project", threads: [] };
const a = { id: "a", name: "Chat A" };
const b = { id: "b", name: "Chat B" };
const c = { id: "c", name: "Chat C" };
const skill = {
  kind: "skills",
  name: "demo-skill",
  handle: "f".repeat(48),
  browseHandle: "a".repeat(36),
} as const;
const slotA = "codexbun.op.a";
const rejection = { status: "failed", reply: "", submissionRejected: true } as const;
const relayHeaders = { [protocolHeader]: protocolRange };
const rejectionHeader = { [sendRejectionHeader]: sendNotDispatched };
const markedRejectionHeaders = { ...relayHeaders, ...rejectionHeader };
const oldModel = { id: "old-model", label: "Old model", efforts: [] };
const availableModel = { id: "available-model", label: "Available model", efforts: [] };
type Post = {
  op: string;
  text: string;
  options: ChatOptions;
};
let root: ReturnType<typeof desktop.dom.createRoot>;
let host: HTMLElement;
let sockets: Socket[];
let posts: { thread: string; post: Post }[];
let history: Record<string, TimelineLine[]>;
let olderHistory: TimelineLine[] | undefined;
let historyStatus: number;
let models: ChatCatalog["models"];
let attachmentsAvailable: boolean;
let readCatalog: () => Promise<Response>;
let previewReads: { path: string; body: string }[];
let imagePreview: (href: string) => string;
let index: () => Promise<Response>;
let directory: () => Promise<Response>;
let timelineDelay: (() => Promise<void>) | undefined;
let threadCreations: { name: string; op: string }[];
let createThread: (input: { name: string; op: string }) => Promise<Response>;
let timelineModel: { model: string; effort: string } | undefined;
let timelineModels: Record<string, { model: string; effort?: string }>;
let timelineMode: "request-approval" | "read-only";
let sendPost: (thread: string, post: Post) => Promise<Response>;
let readOperation: (path: string) => Promise<Response>;
let controlPost: (path: string, body: object) => Promise<Response>;
let readQuestions: (thread: string) => Promise<Response>;
let readCollaborators: (thread: string) => Promise<Response>;
let collaboratorReads: { thread: string; authorization: string | null }[];
let answerQuestion: (thread: string, body: unknown) => Promise<Response>;

function render({
  pair = binding,
  connected = true,
  follow = true,
  active = true,
  visible = true,
  devicePermissions,
}: {
  pair?: typeof binding;
  connected?: boolean;
  follow?: boolean;
  active?: boolean;
  visible?: boolean;
  devicePermissions?: ComponentProps<typeof Projects>["devicePermissions"];
} = {}) {
  root.render(
    <Projects
      key={pair.token}
      binding={pair}
      devicePermissions={devicePermissions}
      connected={connected}
      active={active}
      visible={visible}
      follow={follow}
      responseNotifications
      settings={() => {}}
    />,
  );
}
const composer = () => inputs.get("文字消息")!;
const draftText = () => host.querySelector('[data-input="文字消息"]')?.textContent;
const button = (label: string) =>
  [...(host.querySelector('[role="dialog"]') ?? host).querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
async function press(label: string) {
  const target = button(label);
  expect(target, label).toBeDefined();
  await act(async () => {
    target!.click();
  });
}
async function visit(chat = a.name) {
  await press(project.name);
  await press(chat);
}
async function switchChat(chat: string) {
  await press("打开会话目录");
  await press(chat);
}
async function input(value: string) {
  await act(async () => composer().onChangeText(value));
}
function select(start: number, end = start) {
  composer().onSelectionChange?.({ nativeEvent: { selection: { start, end } } });
}
async function enterStructuredDraft() {
  const literal = "🙂 中文 $demo-skill，再选 $";
  await act(async () => composer().onFocus?.());
  await input(literal);
  await act(async () => {
    select(literal.length);
  });
  expect(picker).toBeDefined();
  await act(async () => picker!.choose(skill, true));
  expect(draftText()).toContain("$demo-skill");
  expect(draftText()).toContain("✦");
  await act(async () => {
    select(3, 5);
  });
  return draftText();
}
async function watch(key: string) {
  const latest = sockets.at(-1)!;
  expect(latest.url).toContain("/threads/a/live");
  await act(async () => latest.onopen?.());
  expect(latest.frames).toEqual([{ type: "watch", op: key }]);
  return latest;
}
function scroll(y: number, content: number, viewport: number) {
  transcript.onScroll?.({
    nativeEvent: {
      contentOffset: { y },
      contentSize: { height: content },
      layoutMeasurement: { height: viewport },
    },
  });
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  measureTranscript = false;
  host = document.createElement("div");
  root = desktop.dom.createRoot(host);
  sockets = [];
  posts = [];
  threadCreations = [];
  timelineModel = undefined;
  timelineModels = {};
  timelineMode = "read-only";
  history = {};
  olderHistory = undefined;
  historyStatus = 200;
  models = [];
  attachmentsAvailable = false;
  readCatalog = async () =>
    Response.json({ models, allowFull: false, ...(attachmentsAvailable && { attachments: true }) });
  previewReads = [];
  imagePreview = () => "data:image/png;base64,iVBORw0KGgo=";
  pickAttachments.mockReset();
  pasteImage.mockReset();
  picker = undefined;
  inputs.clear();
  storage.clear();
  index = async () => Response.json({ projects: [project], permissions: { createThread: true } });
  directory = async () => Response.json({ threads: [a, b] });
  timelineDelay = undefined;
  createThread = async ({ name }) => Response.json({ thread: { ...a, name } });
  writeReceipt = async (slot, value) => {
    storage.set(slot, value);
  };
  deleteReceipt = async (slot) => {
    storage.delete(slot);
  };
  sendPost = async () => Response.json({ status: "pending", reply: "" });
  readOperation = async () => Response.json({}, { status: 409 });
  controlPost = async () => Response.json({ accepted: true });
  readQuestions = async () => Response.json([]);
  readCollaborators = async () => Response.json([]);
  collaboratorReads = [];
  answerQuestion = async () => Response.json({ answered: true });
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", async (address: string, options: RequestInit) => {
    const url = new URL(address);
    const path = url.pathname;
    if (path === "/v1/projects") return index();
    if (path === "/v1/catalog") return readCatalog();
    if (path.startsWith("/v1/resources/")) return Response.json({ references: [], partial: false });
    if (path === "/v1/projects/project/threads") {
      if (options.method !== "POST") return directory();
      if (typeof options.body !== "string") throw Error("Missing JSON creation body");
      const create = JSON.parse(options.body) as { name: string; op: string };
      threadCreations.push(create);
      return createThread(create);
    }
    if (
      path.includes("/operations/") &&
      options.method === "POST" &&
      typeof options.body === "string"
    )
      return controlPost(path, JSON.parse(options.body) as object);
    if (path === "/v1/projects/other-project/threads") return Response.json({ threads: [c] });
    if (path.includes("/operations/") && options.method === "GET") return readOperation(path);
    if (path.endsWith("/file-preview") && typeof options.body === "string") {
      previewReads.push({ path, body: options.body });
      return Response.json({
        relativePath: "Attachment image",
        imageUrl: imagePreview(JSON.parse(options.body).href),
      });
    }
    const collaboratorThread = /^\/v1\/threads\/([abc])\/collaborators$/.exec(path)?.[1];
    if (collaboratorThread) {
      if (options.method !== "GET" || options.body != null) throw Error("Expected a read-only GET");
      collaboratorReads.push({
        thread: collaboratorThread,
        authorization: new Headers(options.headers).get("Authorization"),
      });
      return readCollaborators(collaboratorThread);
    }
    const questionThread =
      /^\/v1\/threads\/([abc])\/questions(?:\?placeholderVersion=1(?:&questionVersion=2)?)?$/.exec(
        path,
      )?.[1];
    if (questionThread) {
      if (options.method !== "POST") return readQuestions(questionThread);
      if (typeof options.body !== "string") throw Error("Missing JSON question answer");
      return answerQuestion(questionThread, JSON.parse(options.body));
    }
    const match = /^\/v1\/threads\/([abc])\/(timeline|messages)$/.exec(path);
    if (!match) throw Error(path);
    const [, thread, action] = match;
    if (action === "timeline") {
      await timelineDelay?.();
      if (historyStatus !== 200)
        return Response.json({}, { status: historyStatus, headers: relayHeaders });
      if (url.searchParams.has("before")) return Response.json({ lines: olderHistory ?? [] });
      return Response.json({
        lines: history[thread] ?? [],
        model: timelineModels[thread] ?? timelineModel,
        permissionMode: timelineMode,
        ...(olderHistory && thread === "a" && { before: "older" }),
      });
    }
    if (typeof options.body !== "string") throw Error("Missing JSON message body");
    const post = JSON.parse(options.body) as Post;
    posts.push({ thread, post });
    return sendPost(thread, post);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test.each(["new", "existing"] as const)(
  "%s composer keeps the attachment entry visible while capability checks and refreshes",
  async (kind) => {
    const first = Promise.withResolvers<Response>();
    readCatalog = () => first.promise;
    await act(async () => render());
    if (kind === "existing") await visit();
    else {
      await press(project.name);
      await press("新建会话");
    }
    await press("添加附件或资源");
    expect(button("添加照片和文件")?.disabled).toBe(true);
    expect(button("添加照片和文件")?.getAttribute("aria-busy")).toBe("true");
    expect(
      host.querySelector('[role="progressbar"][aria-label="正在检查附件发送能力"]'),
    ).not.toBeNull();
    expect(host.textContent).not.toContain("正在检查附件发送能力");
    await act(async () => first.resolve(Response.json({ models, allowFull: false })));
    expect(button("添加照片和文件")?.disabled).toBe(true);
    expect(host.textContent).toContain("当前电脑端不支持发送附件。");
    expect(button("应用与插件")?.disabled).toBe(false);
    expect(button("技能与应用")?.disabled).toBe(false);

    readCatalog = async () => Response.json({}, { status: 403, headers: relayHeaders });
    await press("重新检查附件能力");
    expect(button("添加照片和文件")?.disabled).toBe(true);
    expect(host.textContent).toContain("当前会话没有附件发送权限。");

    readCatalog = async () => Response.json({}, { status: 503, headers: relayHeaders });
    await act(async () => vi.advanceTimersByTimeAsync(800));
    await press("重新检查附件能力");
    expect(host.textContent).toContain("暂时无法检查附件发送能力。");
    const available = Promise.withResolvers<Response>();
    readCatalog = () => available.promise;
    await act(async () => vi.advanceTimersByTimeAsync(800));
    await press("重新检查附件能力");
    expect(button("添加照片和文件")?.getAttribute("aria-busy")).toBe("true");
    await act(async () =>
      available.resolve(Response.json({ models, allowFull: false, attachments: true })),
    );
    expect(button("添加照片和文件")?.disabled).toBe(false);
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(button("发送文字")?.disabled).toBe(true);
    await input("Peer text still sends");
    expect(button("发送文字")?.disabled).toBe(false);
    await press("发送文字");
    expect(posts.map(({ post }) => [post.text, post.options.attachments])).toEqual([
      ["Peer text still sends", undefined],
    ]);
  },
);

test("posts @ file search only from a browsable thread and sends the selected path as text", async () => {
  const searches: Array<{ path: string; method?: string; body: unknown }> = [];
  const existing = fetch;
  vi.stubGlobal("fetch", (address: string, options: RequestInit) => {
    const { pathname } = new URL(address);
    if (pathname.endsWith("/file-search")) {
      searches.push({
        path: pathname,
        method: options.method,
        body: JSON.parse(options.body as string),
      });
      return Promise.resolve(Response.json({ paths: ["docs/Read me.md"] }));
    }
    return existing(address, options);
  });
  await act(async () => render());
  await visit();
  await act(async () => composer().onFocus?.());
  await input("Inspect @read next");
  await act(async () => {
    select("Inspect @read".length);
  });
  await act(async () => render({ active: false }));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(searches).toEqual([]);
  await act(async () => render());
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(searches).toEqual([
    { path: "/v1/threads/a/file-search", method: "POST", body: { query: "read" } },
  ]);
  await press("插入文件路径 docs/Read me.md");
  expect(draftText()).toBe('Inspect "docs/Read me.md" next');
  await press("发送文字");
  expect(posts).toHaveLength(1);
  expect(posts[0].post.text).toBe('Inspect "docs/Read me.md" next');
  expect(posts[0].post.options?.attachments).toBeUndefined();
  expect(posts[0].post.options?.resourceHandles).toBeUndefined();
});

test("the edit modal owns @ file search and drops in-flight results on browse revocation", async () => {
  const editKey = "a".repeat(36);
  history.a = [{ role: "user", text: "Original", editKey }];
  const pending = Promise.withResolvers<Response>();
  const queries: string[] = [];
  const existing = fetch;
  vi.stubGlobal("fetch", (address: string, options: RequestInit) => {
    if (new URL(address).pathname === "/v1/threads/a/file-search") {
      const { query } = JSON.parse(options.body as string);
      queries.push(query);
      return query === "pending"
        ? pending.promise
        : Promise.resolve(Response.json({ paths: ["src/composer.ts"] }));
    }
    return existing(address, options);
  });
  await act(async () => render());
  await visit();
  await act(async () => composer().onFocus?.());
  await input("@background");
  await press("编辑消息");
  const editor = () => inputs.get("编辑消息内容")!;
  await act(async () => editor().onFocus?.());
  await act(async () => editor().onChangeText("Original @composer"));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(queries).toEqual(["composer"]);
  await press("插入文件路径 src/composer.ts");
  expect(editor().value).toBe('Original "src/composer.ts" ');
  expect(draftText()).toBe("@background");
  await act(async () => editor().onChangeText("Original @pending"));
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(queries).toEqual(["composer", "pending"]);
  await act(async () =>
    render({
      devicePermissions: {
        readProjects: false,
        createThread: false,
        createProject: false,
        allowFull: false,
        otherModes: false,
      },
    }),
  );
  await act(async () => pending.resolve(Response.json({ paths: ["private/late.md"] })));
  expect(host.textContent).not.toContain("private/late.md");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(posts).toHaveLength(0);
});

test("sends PDF, Office, binary and zero-byte text from a single selection with their MIME and bytes", async () => {
  attachmentsAvailable = true;
  const items = [
    { name: "plan.pdf", mimeType: "application/pdf", base64: "JVBERi2A" },
    {
      name: "report.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      base64: "UEsDBP8=",
    },
    { name: "dump.bin", mimeType: "application/octet-stream", base64: "AP8HEg==" },
    { name: "empty.txt", mimeType: "text/plain", base64: "" },
  ];
  pickAttachments.mockResolvedValue({ items });
  await act(async () => render());
  await visit();
  await press("添加附件或资源");
  await press("添加照片和文件");
  expect(pickAttachments).toHaveBeenCalledExactlyOnceWith([]);
  await press("预览 empty.txt");
  expect(host.textContent).toContain("text/plain · 0 B");
  expect(host.textContent).toContain("空文本文件");
  await press("返回");
  await press("预览 plan.pdf");
  expect(host.textContent).toContain("application/pdf · 6 B");
  await press("返回");
  await press("发送带附件的消息");
  expect(posts.map(({ post }) => [post.text, post.options.attachments])).toEqual([["", items]]);
});

test("ignores a picker result after switching conversations or opening an edit, and accepts normal Android backgrounding", async () => {
  attachmentsAvailable = true;
  const attachment = { name: "picked.txt", mimeType: "text/plain", base64: "dGVzdA==" };
  history.a = [{ role: "user", text: "Previous message", editKey: "user-key" }];
  await act(async () => render());
  await visit();
  const startPick = async () => {
    const result = Promise.withResolvers<{ items: MobileChatAttachment[] }>();
    pickAttachments.mockReturnValueOnce(result.promise);
    await press("添加附件或资源");
    await press("添加照片和文件");
    expect(host.querySelector('[role="progressbar"][aria-label="正在读取附件"]')).not.toBeNull();
    expect(host.textContent).not.toContain("正在读取附件");
    return result;
  };
  const oldRoute = await startPick();
  await switchChat(b.name);
  await input("Keep B draft");
  await act(async () => oldRoute.resolve({ items: [attachment] }));
  expect(button("移除 picked.txt")).toBeUndefined();
  expect(draftText()).toBe("Keep B draft");
  await switchChat(a.name);
  expect(button("移除 picked.txt")).toBeUndefined();
  const oldMode = await startPick();
  await press("编辑消息");
  await act(async () => oldMode.resolve({ items: [attachment] }));
  await press("取消");
  expect(button("移除 picked.txt")).toBeUndefined();

  const systemPicker = await startPick();
  await act(async () => render({ active: false }));
  await act(async () => systemPicker.resolve({ items: [attachment] }));
  await act(async () => render());
  expect(button("移除 picked.txt")).toBeDefined();
  expect(host.querySelector('[role="progressbar"][aria-label="正在读取附件"]')).toBeNull();
  expect(posts).toHaveLength(0);
});

test("a file-only draft survives a relay downgrade and can send explicitly after reconnect", async () => {
  attachmentsAvailable = true;
  const attachment = { name: "notes.txt", mimeType: "text/plain", base64: "dGVzdA==" };
  pickAttachments.mockResolvedValue({ items: [attachment] });
  await act(async () => render());
  await visit();
  await press("添加附件或资源");
  await press("添加照片和文件");
  expect(button("移除 notes.txt")).toBeDefined();
  await press("预览 notes.txt");
  expect(host.textContent).toContain("test");
  await press("返回");
  await switchChat(b.name);
  expect(button("移除 notes.txt")).toBeUndefined();
  await switchChat(a.name);
  expect(button("发送带附件的消息")?.disabled).toBe(false);
  attachmentsAvailable = false;
  sendPost = async () => Response.json({}, { status: 400, headers: markedRejectionHeaders });
  await press("发送带附件的消息");
  expect(posts[0].post).toMatchObject({
    text: "",
    options: { attachments: [attachment], permissionMode: "read-only" },
  });
  expect(button("移除 notes.txt")).toBeDefined();
  expect(button("发送带附件的消息")?.disabled).toBe(true);
  expect(storage.has(slotA)).toBe(false);
  expect(posts).toHaveLength(1);
  attachmentsAvailable = true;
  await act(async () => render({ connected: false }));
  await act(async () => render());
  expect(button("发送带附件的消息")?.disabled).toBe(false);
  sendPost = async () => Response.json({ status: "pending", reply: "" });
  await press("发送带附件的消息");
  expect(posts).toHaveLength(2);
  expect(posts[1].post.options.attachments).toEqual([attachment]);
});

test("sends a pasted image as the first message and keeps pasted text as text", async () => {
  attachmentsAvailable = true;
  const image = { name: "Phone.jpg", mimeType: "image/jpeg", base64: "/9j/" };
  pasteImage.mockResolvedValue({ items: [image] });
  await act(async () => render());
  await press(project.name);
  await press("新建会话");
  await input("content://documents/file.txt");
  expect(pasteImage).not.toHaveBeenCalled();
  expect(button("移除 file.txt")).toBeUndefined();
  await input("");
  await press("添加附件或资源");
  await press("粘贴图片");
  expect(pasteImage).toHaveBeenCalledExactlyOnceWith([]);
  expect(host.querySelector('img[src="data:image/jpeg;base64,/9j/"]')).not.toBeNull();
  expect(threadCreations).toHaveLength(0);
  await press("发送带附件的消息");
  expect(threadCreations).toHaveLength(1);
  expect(posts.map(({ post }) => [post.text, post.options.attachments])).toEqual([["", [image]]]);
});

test("previewing and removing one of four draft attachments leave the other items and text intact", async () => {
  attachmentsAvailable = true;
  const items = [
    { name: "notes.txt", mimeType: "text/plain", base64: "dGVzdA==" },
    {
      name: "a-very-long-filename-for-the-first-project-image.png",
      mimeType: "image/png",
      base64: "iVBORw0KGgo=",
    },
    { name: "archive.zip", mimeType: "application/zip", base64: "QUJD" },
    { name: "detail.jpg", mimeType: "image/jpeg", base64: "/9j/" },
  ];
  pickAttachments.mockResolvedValue({ items });
  await act(async () => render());
  await visit();
  await input("Keep the draft body");
  await press("添加附件或资源");
  await press("添加照片和文件");
  for (const { name } of items) expect(button(`移除 ${name}`)?.disabled).toBe(false);
  await press(`预览 ${items[1].name}`);
  expect(host.querySelector(`img[alt="${items[1].name}"]`)).not.toBeNull();
  await press("返回");
  await press(`移除 ${items[1].name}`);
  expect(button(`预览 ${items[1].name}`)).toBeUndefined();
  expect(button(`移除 ${items[1].name}`)).toBeUndefined();
  for (const { name } of [items[0], items[2], items[3]])
    expect(button(`移除 ${name}`)?.disabled).toBe(false);
  expect(draftText()).toBe("Keep the draft body");
  expect(posts).toHaveLength(0);
  await press("发送带附件的消息");
  expect(posts[0].post.options.attachments).toEqual([items[0], items[2], items[3]]);
});

test.each(["received", "lost"] as const)(
  "keeps mixed text and attachments together once across a %s POST receipt and history refresh",
  async (receipt) => {
    attachmentsAvailable = true;
    const text = "  原样🙂  \n\n  keep  these spaces  ";
    const image = { name: "original.png", mimeType: "image/png", base64: "iVBORw0KGgo=" };
    const file = { name: "notes.txt", mimeType: "text/plain", base64: "77u/dGVzdA==" };
    const imageLink = { href: "restored.png", ticket: "a".repeat(36) };
    const accepted = {
      role: "user",
      id: "restored-mixed-input",
      text,
      attachments: [
        { name: "附件 1", mimeType: "image/png", bytes: 8, preview: imageLink },
        { name: file.name, mimeType: "text/plain", bytes: 7 },
      ],
    } as const;
    const prior = {
      ...accepted,
      id: "earlier-identical-message",
      attachments: [...accepted.attachments],
    };
    const reply = {
      role: "assistant",
      id: "reply-to-mixed-input",
      text: "Acknowledged the two attachments.",
    } as const;
    history.a = [prior];
    pickAttachments.mockResolvedValue({ items: [image, file] });
    const post = Promise.withResolvers<Response>();
    sendPost = () => post.promise;
    await act(async () => render());
    await visit();
    await input(text);
    await press("添加附件或资源");
    await press("添加照片和文件");
    await press("发送带附件的消息");
    expect(posts).toHaveLength(1);
    expect(posts[0].post).toMatchObject({ text, options: { attachments: [image, file] } });
    const { op } = posts[0].post;
    expect(storage.get(slotA)).toBe(op);
    expect(draftText()).toBe("");

    const expectGrouped = (imageName: string) => {
      const rows = [...host.querySelectorAll('[data-message="user"]')];
      expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([text, text]);
      const latest = rows[1];
      expect(latest.textContent).toContain(text);
      expect(latest.textContent).toContain(file.name);
      expect(latest.querySelector(`[aria-label="查看图片 ${imageName}"] img`)).not.toBeNull();
      expect(latest.querySelectorAll("img")).toHaveLength(1);
    };
    expectGrouped(image.name);
    await act(async () => {
      if (receipt === "lost") post.reject(new Error("POST response lost"));
      else post.resolve(Response.json({ status: "pending", reply: "" }));
    });
    expectGrouped(image.name);
    const restored = { ...accepted, attachments: [...accepted.attachments] };
    if (receipt === "received") {
      // The desktop can publish the new user row before sending the final receipt.
      history.a = [prior, restored, reply];
      await press("刷新会话");
      expect(storage.get(slotA)).toBe(op);
      expectGrouped("附件 1");
    }
    const socket = await watch(op);
    await act(async () =>
      socket.deliver({ status: "completed", reply: reply.text, timeline: [reply] }),
    );
    expect(storage.has(slotA)).toBe(false);
    if (receipt === "lost") {
      // A receipt can also finish before the desktop publishes the new history row.
      expectGrouped(image.name);
      history.a = [prior, restored, reply];
      await press("刷新会话");
    }
    expectGrouped("附件 1");
    expect(host.querySelectorAll('[data-message="assistant"]')).toHaveLength(1);
    await switchChat(b.name);
    await switchChat(a.name);
    expectGrouped("附件 1");
    expect(posts).toHaveLength(1);
  },
);

test("renders history images through the current conversation ticket and opens the loaded preview", async () => {
  const link = { href: "opaque.png", ticket: "a".repeat(36) };
  history.a = [
    {
      role: "user",
      id: "image-user",
      text: "",
      attachments: [{ name: "User image", mimeType: "image/png", preview: link }],
    },
    {
      role: "assistant",
      id: "image-reply",
      text: "",
      attachments: [
        {
          name: "Generated image",
          mimeType: "image/png",
          preview: { ...link, ticket: "b".repeat(36) },
        },
      ],
    },
  ];
  await act(async () => render());
  await visit();
  expect(previewReads.map(({ path, body }) => [path, JSON.parse(body)])).toEqual([
    ["/v1/threads/a/file-preview", link],
    ["/v1/threads/a/file-preview", { ...link, ticket: "b".repeat(36) }],
  ]);
  expect(host.querySelectorAll("[data-transcript] img")).toHaveLength(2);
  expect(button("添加附件或资源")?.disabled).toBe(false);
  await press("查看图片 Generated image");
  expect(host.querySelector('img[alt="Generated image"]')).not.toBeNull();
  expect(previewReads).toHaveLength(2);
});

test("renders project Markdown images at their reply position during streaming and after history refresh", async () => {
  await act(async () => render());
  await visit();
  await input("Show project figures");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  const direct = { href: "./docs/chart.png", ticket: "a".repeat(36), image: true } as const;
  const reference = { href: "docs/sample.gif", ticket: "b".repeat(36), image: true } as const;
  const remote = {
    href: "https://example.test/tracker.png",
    ticket: "c".repeat(36),
    image: true,
  } as const;
  const outside = { href: "../private.png", ticket: "d".repeat(36), image: true } as const;
  const invalidResponse = { href: "./docs/bad.png", ticket: "e".repeat(36), image: true } as const;
  const legacy = { href: "./old.png", ticket: "f".repeat(36) };
  imagePreview = (href) =>
    href === invalidResponse.href
      ? remote.href
      : href === reference.href
        ? "data:image/gif;base64,R0lGODlh"
        : "data:image/png;base64,iVBORw0KGgo=";
  const text = [
    "Before **![Direct](./docs/chart.png)** after.",
    "",
    "![Reference][figure] ![Remote](https://example.test/tracker.png) ![Outside](../private.png) ![Legacy](./old.png)",
    "",
    "![Bad response](./docs/bad.png)",
    "",
    "[figure]: docs/sample.gif",
  ].join("\n");
  const reply = {
    id: "markdown-image-reply",
    role: "assistant",
    text,
    fileLinks: [direct, reference, remote, outside, invalidResponse, legacy],
  } as const;
  await act(async () =>
    socket.deliver({
      status: "pending",
      reply: text,
      timeline: [{ ...reply, fileLinks: [...reply.fileLinks] }],
    }),
  );
  const shown = host.querySelector('[data-message="assistant"]')!;
  const buttonImage = button("查看图片 Direct")!;
  expect(buttonImage.querySelector("img")).not.toBeNull();
  expect(shown.textContent).toMatch(/Before.*after/);
  expect(buttonImage.parentElement?.previousElementSibling?.textContent).toBe("Before ");
  expect(buttonImage.parentElement?.nextElementSibling?.textContent).toBe(" after.");
  expect(shown.textContent).toContain("Remote Outside Legacy");
  expect(shown.querySelectorAll("img")).toHaveLength(2);
  expect(button("查看图片 Bad response")?.querySelector("img")).toBeNull();
  expect(previewReads.map(({ body }) => JSON.parse(body))).toEqual(
    [direct, reference, invalidResponse].map(({ href, ticket }) => ({ href, ticket })),
  );
  await press("Legacy");
  expect(host.querySelector(`[data-file-preview="${legacy.ticket}"]`)).not.toBeNull();
  await press("查看图片 Reference");
  expect(host.querySelector('img[alt="Reference"]')?.getAttribute("src")).toMatch(
    /^data:image\/gif;/,
  );
  await press("返回");
  history.a = [{ ...reply, fileLinks: [...reply.fileLinks] }];
  await act(async () => socket.deliver({ status: "completed", reply: text, timeline: history.a }));
  await act(async () => root.unmount());
  root = desktop.dom.createRoot(host);
  previewReads.length = 0;
  await act(async () => render());
  if (!host.querySelector('[data-message="assistant"]')) await visit();
  expect(host.querySelectorAll('[data-message="assistant"] img')).toHaveLength(2);
  expect(previewReads.map(({ path }) => path)).toEqual(Array(3).fill("/v1/threads/a/file-preview"));
});

test("opens a short text attachment's ticket while showing metadata for other files", async () => {
  const preview = { href: "opaque.txt", ticket: "c".repeat(36) };
  history.a = [
    {
      role: "user",
      text: "",
      attachments: [
        { name: "notes.txt", mimeType: "text/plain", bytes: 12, preview },
        { name: "archive.zip", mimeType: "application/octet-stream", bytes: 1024 },
      ],
    },
  ];
  await act(async () => render());
  await visit();
  expect(previewReads).toHaveLength(0);
  expect(host.textContent).toContain("archive.zip");
  expect(host.textContent).toContain("1.0 KB");
  expect(button("预览文件 archive.zip")).toBeUndefined();
  await press("预览文件 notes.txt");
  expect(host.querySelector(`[data-file-preview="${preview.ticket}"]`)).not.toBeNull();
});

test("preserves a structured draft and cursor through storage failure and switching, then clears only A on acceptance", async () => {
  await act(async () => render());
  await visit();
  const original = await enterStructuredDraft();
  const write = writeReceipt;
  writeReceipt = async (key, value) => {
    // Secure storage may reject after the write has happened.
    await write(key, value);
    throw Error("receipt write failed");
  };
  await press("发送文字");
  expect(host.textContent).toContain("未发送，草稿已保留");
  expect(draftText()).toBe(original);
  expect(posts).toHaveLength(0);
  expect(sockets).toHaveLength(0);
  expect(storage.has(slotA)).toBe(false);

  await switchChat(b.name);
  await input("B 草稿");
  await switchChat(a.name);
  expect(draftText()).toBe(original);
  expect(setNativeSelection).toHaveBeenLastCalledWith(3, 5);
  writeReceipt = write;
  await press("发送文字");
  expect(posts).toHaveLength(1);
  expect(posts[0].post.text).toContain("$demo-skill");
  expect(posts[0].post.options).toMatchObject({
    resourceHandles: [skill.handle],
    resourceOffsets: ["🙂 中文 $demo-skill，再选 ".length],
  });
  expect(draftText()).toBe("");
  await switchChat(b.name);
  expect(draftText()).toBe("B 草稿");
  await act(async () => render({ pair: otherBinding }));
  await visit(b.name);
  expect(draftText()).toBe("");
});

test.each(["loss", "403", "accepted"])(
  "checks the same operation after %s, unknown, navigation and reconnect",
  async (failure) => {
    sendPost = async () => {
      if (failure === "403") return Response.json({}, { status: 403 });
      if (failure === "accepted") return Response.json({ status: "pending", reply: "" });
      throw Error("response lost after receipt");
    };
    const oldUser = { role: "user", text: "同一条提问" } as const;
    const oldAnswer = { id: "previous-answer", role: "assistant", text: "上一条回复" } as const;
    history.a = [oldUser, oldAnswer];
    await act(async () => render());
    await visit();
    await input("同一条提问");
    await press("发送文字");
    const op = posts[0].post.op;
    if (failure !== "accepted") expect(host.textContent).toContain("送达待核实");
    expect(draftText()).toBe("");
    const first = await watch(op);
    await act(async () => first.deliver({ status: "unknown", reply: "" }));
    expect(button("发送文字")?.disabled).toBe(true);
    expect(storage.get(slotA)).toBe(op);
    const status = failure === "accepted" ? "回复状态待核实" : "送达待核实";
    const receiptRow = host.querySelector('[data-testid="receipt-status"]');
    const inputField = host.querySelector('[data-input="文字消息"]')!;
    expect(receiptRow?.textContent).toContain(status);
    expect(receiptRow?.contains(button("核对状态")!)).toBe(true);
    expect(receiptRow?.closest("[data-transcript]")).toBeNull();
    expect(
      receiptRow!.compareDocumentPosition(inputField) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await press("核对状态");
    await watch(op);
    await switchChat(b.name);
    await switchChat(a.name);
    expect(host.textContent).toContain(status);
    await watch(op);
    await act(async () => render({ connected: false }));
    await act(async () => render({ connected: true }));
    const final = await watch(op);
    // A bounded timeline can evict the first unkeyed user row but retain its following answer.
    history.a = failure === "403" ? [oldAnswer, oldUser] : [oldUser, oldAnswer, { ...oldUser }];
    await act(async () => final.deliver({ status: "failed", reply: "partial response" }));
    expect(storage.has(slotA)).toBe(false);
    expect(host.textContent).toContain("回复失败");
    expect(host.textContent).not.toContain(status);
    expect(button("核对状态")).toBeUndefined();
    expect(
      [...host.querySelectorAll('[data-message="user"]')].map((row) =>
        row.getAttribute("aria-label"),
      ),
    ).toEqual(failure === "403" ? ["同一条提问"] : ["同一条提问", "同一条提问"]);
    expect(posts).toHaveLength(1);
    expect(draftText()).toBe("");
  },
);

async function confirmFinish() {
  await press("结束跟踪");
  const [, message, buttons] = confirmAlert.mock.lastCall!;
  expect(message).toContain("再次发送相同内容可能重复执行");
  await act(async () => buttons.find(({ text }) => text === "结束跟踪并继续")?.onPress?.());
}

test("a reloaded unknown receipt remains locked until the exact SecureStore deletion succeeds", async () => {
  const op = "reloaded-operation-01";
  storage.set(slotA, op);
  history.a = [{ role: "assistant", text: "已有会话历史" }];
  await act(async () => render());
  await visit();
  await input("新的手写草稿");
  const first = await watch(op);
  expect(button("结束跟踪")).toBeUndefined();
  expect(button("发送文字")?.disabled).toBe(true);

  const read = vi.fn(async () => Response.json({ status: "unknown", reply: "" }));
  readOperation = read;
  // A phone can die after persisting the receipt but before the host sees a POST.
  // The relay may close its watch for that operation, then resolve ambiguity over HTTPS.
  await act(async () => first.close());
  const failedDelete = vi.fn(async () => {
    throw Error("SecureStore delete failed");
  });
  deleteReceipt = failedDelete;
  await confirmFinish();
  expect(failedDelete).toHaveBeenCalledWith(slotA);
  expect(read).toHaveBeenCalledWith(`/v1/threads/a/operations/${op}`);
  expect(storage.get(slotA)).toBe(op);
  expect(button("结束跟踪")).toBeDefined();
  expect(button("发送文字")?.disabled).toBe(true);
  expect(host.textContent).toContain("请重试");

  deleteReceipt = async (slot) => {
    storage.delete(slot);
  };
  history.a = [...history.a, { role: "assistant", text: "重新读取的新历史" }];
  await confirmFinish();
  expect(storage.has(slotA)).toBe(false);
  expect(draftText()).toBe("新的手写草稿");
  expect(host.textContent).toContain("已有会话历史");
  expect(host.textContent).toContain("重新读取的新历史");
  expect(posts).toHaveLength(0);
  expect(button("发送文字")?.disabled).toBe(false);
  await press("发送文字");
  expect(posts).toHaveLength(1);
  expect(posts[0].post.op).not.toBe(op);
  await act(async () => first.deliver({ status: "completed", reply: "stale" }));
  expect(storage.get(slotA)).toBe(posts[0].post.op);
  expect(host.textContent).not.toContain("stale");
});

test("a live pending receipt reached during a second check withdraws the finish action", async () => {
  const op = "pending-operation-01";
  storage.set(slotA, op);
  await act(async () => render());
  await visit();
  const socket = await watch(op);
  await act(async () => socket.deliver({ status: "pending", reply: "" }));
  expect(button("结束跟踪")).toBeUndefined();
  await act(async () => socket.deliver({ status: "unknown", reply: "" }));
  readOperation = async () => Response.json({ status: "pending", reply: "" });
  await confirmFinish();
  expect(button("结束跟踪")).toBeUndefined();
  expect(storage.get(slotA)).toBe(op);
  expect(posts).toHaveLength(0);
  await watch(op);
});

test("uses the recovered terminal receipt and history instead of duplicating the optimistic message", async () => {
  sendPost = async () => {
    throw Error("POST receipt lost");
  };
  await act(async () => render());
  await visit();
  await input("原消息");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  expect(button("结束跟踪")).toBeUndefined();
  await act(async () => socket.deliver({ status: "unknown", reply: "" }));
  history.a = [
    { id: "recovered-user", role: "user", text: "原消息" },
    { id: "recovered-reply", role: "assistant", text: "原回复" },
  ];
  readOperation = async () => Response.json({ status: "completed", reply: "" });
  await confirmFinish();
  expect(storage.has(slotA)).toBe(false);
  expect(button("结束跟踪")).toBeUndefined();
  expect(draftText()).toBe("");
  expect(host.querySelectorAll('[data-message="user"]')).toHaveLength(1);
  expect(host.textContent).toContain("原回复");
  expect(posts).toHaveLength(1);
});

test("shows a verified failed turn with an empty reply after reloading its receipt", async () => {
  const op = "failed-operation-01";
  storage.set(slotA, op);
  history.a = [{ id: "failed-turn-user", role: "user", text: "已受理的消息" }];
  const read = vi.fn(async () =>
    Response.json({ status: "failed", reply: "", turnAccepted: true }),
  );
  readOperation = read;
  await act(async () => render());
  await visit();
  const socket = await watch(op);
  await act(async () => socket.close());

  const messages = host.querySelector("[data-transcript]");
  expect(messages?.textContent).toContain("回复失败");
  expect(messages?.textContent).not.toContain("未能确认电脑是否开始回复");
  expect(messages?.querySelectorAll('[data-message="assistant"]')).toHaveLength(0);
  expect(messages?.querySelectorAll('[data-message="user"]')).toHaveLength(1);
  expect(read).toHaveBeenCalledExactlyOnceWith(`/v1/threads/a/operations/${op}`);
  expect(storage.has(slotA)).toBe(false);
  expect(posts).toHaveLength(0);
});

test("an edit can add just a skill without borrowing or replacing the normal draft", async () => {
  const editKey = "a".repeat(36);
  history.a = [{ role: "user", text: "旧消息", editKey }];
  await act(async () => render());
  await visit();
  await input("独立草稿");
  await press("编辑消息");
  const editor = () => inputs.get("编辑消息内容")!;
  await act(async () => editor().onFocus?.());
  await act(async () => editor().onChangeText("旧消息@"));
  await act(async () =>
    editor().onSelectionChange?.({ nativeEvent: { selection: { start: 4, end: 4 } } }),
  );
  expect(picker).toBeDefined();
  await act(async () => picker!.choose(skill, true));
  await press("保存并重新发送");
  expect(posts[0].post).toMatchObject({
    text: "旧消息",
    options: { editKey, resourceHandles: [skill.handle], resourceOffsets: [3] },
  });
  expect(draftText()).toBe("独立草稿");
});

test("acknowledges an uncertain edit without reusing its old edit handle or overwriting the composer", async () => {
  const original = { role: "user", text: "编辑前的消息", editKey: "old-edit-handle" } as const;
  history.a = [original];
  sendPost = async () => {
    throw Error("POST receipt lost");
  };
  await act(async () => render());
  await visit();
  await input("独立的普通草稿");
  await press("编辑消息");
  await act(async () => inputs.get("编辑消息内容")?.onChangeText("待核实的替换内容"));
  await press("保存并重新发送");
  const socket = await watch(posts[0].post.op);
  await act(async () => socket.deliver({ status: "unknown", reply: "" }));
  history.a = [];
  readOperation = async () => Response.json({ status: "unknown", reply: "" });
  await confirmFinish();
  expect(posts).toHaveLength(1);
  expect(storage.has(slotA)).toBe(false);
  expect(draftText()).toBe("独立的普通草稿");
  expect(host.textContent).toContain("待核实的替换内容");
  expect(button("保存并重新发送")).toBeUndefined();
  expect(button("编辑消息")).toBeUndefined();
});

test.each([false, true])(
  "a connected read-only chat can check the receipt while revoked access keeps it (revoked = %s)",
  async (revoked) => {
    const op = "readonly-operation-01";
    storage.set(slotA, op);
    await act(async () => render());
    await visit();
    const socket = await watch(op);
    await act(async () => socket.deliver({ status: "unknown", reply: "" }));
    historyStatus = revoked ? 403 : 200;
    const read = vi.fn(async () => Response.json({ status: "unknown", reply: "" }));
    readOperation = read;
    await confirmFinish();
    expect(posts).toHaveLength(0);
    expect(button("结束跟踪")).toBeUndefined();
    if (revoked) {
      expect(read).not.toHaveBeenCalled();
      expect(storage.get(slotA)).toBe(op);
      expect(host.textContent).toContain("无法访问此会话");
    } else {
      expect(read).toHaveBeenCalledOnce();
      expect(storage.has(slotA)).toBe(false);
    }
  },
);

test("a bare terminal failure unlocks with neutral copy while an explicit rejection restores the draft", async () => {
  sendPost = async () => Response.json({ status: "failed", reply: "" });
  await act(async () => render());
  await visit();
  await input("操作结果不能推断");
  await press("发送文字");
  expect(storage.has(slotA)).toBe(false);
  expect(host.textContent).toContain("未能确认电脑是否开始回复");
  expect(host.textContent).not.toContain("回复失败");
  expect(draftText()).toBe("");

  sendPost = async () => Response.json({ status: "pending", reply: "" });
  const original = await enterStructuredDraft();
  await press("发送文字");
  expect(draftText()).toBe("");
  const rejected = await watch(posts[1].post.op);
  await act(async () =>
    rejected.deliver({ status: "failed", reply: "", submissionRejected: true }),
  );
  expect(draftText()).toBe(original);
  expect(setNativeSelection).toHaveBeenLastCalledWith(3, 5);
  expect(host.textContent).toContain("草稿已保留");
  expect(storage.has(slotA)).toBe(false);
  expect(button("发送文字")?.disabled).toBe(false);
});

test("another chat can send during an in-flight POST and an early rejection preserves newer edits", async () => {
  const postA = Promise.withResolvers<Response>();
  sendPost = async (thread) =>
    thread === "a" ? postA.promise : Response.json({ status: "pending", reply: "" });
  await act(async () => render());
  await visit();
  await enterStructuredDraft();
  await press("发送文字");
  await switchChat(b.name);
  await input("other route");
  await press("发送文字");
  expect(posts.map(({ thread }) => thread)).toEqual(["a", "b"]);
  await switchChat(a.name);
  await act(async () => {
    select(0, draftText()!.length);
    composer().onChangeText("更新后的草稿");
  });
  await act(async () => postA.resolve(Response.json({ status: "pending", reply: "" })));
  const aSocket = await watch(posts[0].post.op);
  await act(async () =>
    aSocket.deliver({ status: "failed", reply: "", failureReason: "permission-changed" }),
  );
  expect(draftText()).toBe("更新后的草稿");
  expect(storage.has(slotA)).toBe(false);
  expect(button("发送文字")?.disabled).toBe(false);
});

test("unbinding while two chats wait for receipt persistence aborts both preflights", async () => {
  await act(async () => render());
  await visit();
  await input("old binding text");
  const writingA = Promise.withResolvers<void>();
  writeReceipt = async (slot, value) => {
    if (slot === slotA) await writingA.promise;
    storage.set(slot, value);
  };
  await press("发送文字");
  expect(draftText()).toBe("");
  expect(posts).toHaveLength(0);
  await switchChat(b.name);
  await input("other chat text");
  await press("发送文字");
  expect(posts).toHaveLength(0);
  await act(async () => render({ pair: otherBinding }));
  await act(async () => writingA.resolve());
  expect(posts).toEqual([]);
  expect(storage.has(slotA)).toBe(false);
  await visit();
  expect(draftText()).toBe("");
});

test("a marked message route miss keeps the draft for one explicit send after recovery", async () => {
  await act(async () => render());
  await visit();
  await input("route missing");
  sendPost = async () =>
    Response.json({}, { status: 404, headers: { "X-CodexBun-Protocol": "1-2" } });
  await press("发送文字");
  expect(draftText()).toBe("route missing");
  expect(host.textContent).toContain("未发送，草稿已保留");
  expect(storage.has(slotA)).toBe(false);
  expect(sockets).toHaveLength(0);
  sendPost = async () => Response.json({ status: "pending", reply: "" });
  await press("发送文字");
  expect(posts).toHaveLength(2);
  expect(posts[0].post.op).not.toBe(posts[1].post.op);
  expect(draftText()).toBe("");
});

test.each([200, 400, 415])(
  "a verified pre-turn rejection (%s) restores the structured draft without a watch",
  async (status) => {
    models = [oldModel, availableModel];
    const pendingPost = Promise.withResolvers<Response>();
    sendPost = () => pendingPost.promise;
    await act(async () => render());
    await visit();
    await press(oldModel.label);
    const original = await enterStructuredDraft();
    await press("发送文字");
    expect(draftText()).toBe("");
    expect(storage.get(slotA)).toBe(posts[0].post.op);
    if (status === 200) models = [availableModel];
    await act(async () =>
      pendingPost.resolve(
        status === 200
          ? Response.json(rejection, { headers: relayHeaders })
          : Response.json({}, { status, headers: markedRejectionHeaders }),
      ),
    );
    expect(draftText()).toBe(original);
    expect(setNativeSelection).toHaveBeenLastCalledWith(3, 5);
    expect(host.textContent).toContain("草稿已保留");
    expect(host.textContent).not.toContain("送达待核实");
    expect(storage.has(slotA)).toBe(false);
    expect(sockets).toHaveLength(0);
    expect(posts).toHaveLength(1);
    expect(posts[0].post.options.model).toBe(oldModel.id);
    if (status === 200) expect(button(oldModel.label)).toBeUndefined();

    await press(availableModel.label);
    sendPost = async () => Response.json({ status: "pending", reply: "" });
    await press("发送文字");
    expect(posts).toHaveLength(2);
    expect(posts[1].post).toEqual({
      ...posts[0].post,
      op: expect.any(String),
      options: { ...posts[0].post.options, model: availableModel.id },
    });
    expect(posts[1].post.op).not.toBe(posts[0].post.op);
    expect(posts[1].post.options.resourceHandles).toEqual([skill.handle]);
  },
);

test.each([
  [400, rejectionHeader],
  [415, relayHeaders],
  [400, { ...markedRejectionHeaders, "Content-Type": "text/html" }],
  [403, relayHeaders],
] as const)(
  "an unverified rejection (%s, %j) keeps the original operation",
  async (status, headers) => {
    sendPost = async () => Response.json(rejection, { status, headers });
    await act(async () => render());
    await visit();
    await input("原消息待核对");
    await press("发送文字");
    const { op } = posts[0].post;
    expect(storage.get(slotA)).toBe(op);
    expect(host.textContent).toContain("送达待核实");
    expect(draftText()).toBe("");
    expect(button("发送文字")?.disabled).toBe(true);
    await watch(op);
    expect(posts).toHaveLength(1);
  },
);

test("restores the draft and releases the receipt when the relay rejects permissions before dispatch", async () => {
  sendPost = async () => Response.json({}, { status: 403, headers: markedRejectionHeaders });
  await act(async () => render());
  await visit();
  await input("这条消息尚未发送");
  await press("发送文字");
  expect(draftText()).toBe("这条消息尚未发送");
  expect(host.textContent).toContain("电脑未允许当前发送权限");
  expect(storage.has(slotA)).toBe(false);
  expect(sockets).toHaveLength(0);
  expect(button("发送文字")?.disabled).toBe(false);
  sendPost = async () => Response.json({ status: "pending", reply: "" });
  await press("发送文字");
  expect(posts).toHaveLength(2);
  expect(posts[1].post.op).not.toBe(posts[0].post.op);
  expect(posts[1].post.text).toBe(posts[0].post.text);
});

test("updates approvals and resumes a paused chat without giving up the local draft", async () => {
  const devicePermissions = {
    readProjects: true,
    allowFull: false,
    otherModes: false,
    approveRequests: false,
    createProject: false,
    createThread: true,
  };
  history.a = [{ role: "assistant", text: "旧消息" }];
  await act(async () => render({ devicePermissions }));
  await visit();
  await input("保留的草稿");
  expect(host.querySelector("[data-approval-panel]")).toBeNull();
  await act(async () =>
    render({ devicePermissions: { ...devicePermissions, approveRequests: true } }),
  );
  expect(host.querySelector("[data-approval-panel]")).toBeDefined();
  await act(async () =>
    render({ devicePermissions: { ...devicePermissions, readProjects: false } }),
  );
  expect(host.textContent).toContain("电脑已暂停项目共享");
  expect(host.textContent).not.toContain("旧消息");
  history.a = [{ role: "assistant", text: "重连后的消息" }];
  await act(async () => render({ devicePermissions }));
  expect(host.textContent).toContain("重连后的消息");
  expect(draftText()).toBe("保留的草稿");
});

test("steering uses the original operation and a late acknowledgement preserves new text", async () => {
  const controlled = Promise.withResolvers<Response>();
  const steer = vi.fn(() => controlled.promise);
  controlPost = steer;
  await act(async () => render());
  await visit();
  await input("start");
  await press("发送文字");
  const op = posts[0].post.op;
  const socket = await watch(op);
  await act(async () => socket.deliver({ status: "pending", reply: "", controlMode: "read-only" }));
  await input("steer once");
  await press("追加到当前回合");
  expect(steer).toHaveBeenCalledExactlyOnceWith(`/v1/threads/a/operations/${op}`, {
    id: expect.any(String),
    action: "steer",
    mode: "read-only",
    text: "steer once",
  });
  await switchChat(b.name);
  await switchChat(a.name);
  expect(button("追加到当前回合")?.disabled).toBe(true);
  await input("draft from after the steering action");
  await act(async () => controlled.resolve(Response.json({ accepted: true })));
  expect(draftText()).toBe("draft from after the steering action");
  expect(button("追加到当前回合")?.disabled).toBe(false);
  expect(host.textContent?.match(/steer once/g)).toHaveLength(1);
  history.a = [
    { role: "user", text: "start" },
    { role: "user", id: "steer-1", text: "steer once" },
    { role: "assistant", id: "reply", text: "partial reply" },
  ];
  await press("刷新会话");
  expect(host.textContent?.match(/steer once/g)).toHaveLength(1);
  await input("steer once");
  await press("追加到当前回合");
  expect(host.textContent?.match(/steer once/g)).toHaveLength(2);
  history.a = [
    ...history.a.slice(0, 2),
    { role: "user", id: "steer-2", text: "steer once" },
    history.a[2],
  ];
  await press("刷新会话");
  expect(host.textContent?.match(/steer once/g)).toHaveLength(2);
  expect(posts).toHaveLength(1);
});

test("project counts distinguish an unread index, an empty result and a cached refresh failure", async () => {
  const pending = Promise.withResolvers<Response>();
  index = () => pending.promise;
  await act(async () => render());
  expect(host.textContent).not.toContain("0 个项目");
  expect(host.textContent).not.toContain("暂无项目");
  await act(async () => pending.resolve(Response.json({ projects: [] })));
  expect(host.textContent).toContain("0 个项目");
  expect(host.textContent).toContain("暂无项目");
  index = async () => Response.json({ projects: [project] });
  await press("刷新会话");
  expect(host.textContent).toContain("1 个项目");
  expect(host.textContent).not.toContain("暂无项目");
  await act(async () => vi.advanceTimersByTimeAsync(800));
  index = async () => Response.json({}, { status: 503 });
  await press("刷新会话");
  expect(host.textContent).toContain("刷新失败，显示上次列表");
  expect(button(project.name)?.disabled).toBe(false);
});

test("opens a project's real rows while revalidating the project index and reopens cached history", async () => {
  history.a = [{ role: "assistant", text: "cached A body" }];
  await act(async () => render({ connected: false }));
  const pendingIndex = Promise.withResolvers<Response>();
  index = () => pendingIndex.promise;
  await act(async () => vi.advanceTimersByTimeAsync(46000));
  await press(project.name);
  expect(button(a.name)).toBeDefined();
  await press(a.name);
  expect(host.textContent).toContain("cached A body");
  const pendingTimeline = Promise.withResolvers<void>();
  timelineDelay = () => pendingTimeline.promise;
  await act(async () => vi.advanceTimersByTimeAsync(31000));
  await press("打开会话目录");
  await press(b.name);
  await press("打开会话目录");
  await press(a.name);
  expect(host.textContent).toContain("cached A body");
  await act(async () => {
    pendingIndex.resolve(Response.json({ projects: [project] }));
    pendingTimeline.resolve();
  });
});

test.runIf(process.env.CODEXBUN_MOBILE_NAV_BENCH === "1")(
  "reports click-to-content percentiles for project and chat navigation",
  async () => {
    vi.useRealTimers();
    const fetchFixture = fetch;
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    vi.stubGlobal("fetch", async (address: string, options: RequestInit) => {
      // Model one remote round trip per read; this fixture does not measure an actual WAN.
      await pause(new URL(address).pathname === "/v1/projects" ? 220 : 120);
      return fetchFixture(address, options);
    });
    index = async () => Response.json({ projects: [project, otherProject] });
    history.a = [{ role: "assistant", text: "Performance reply A" }];
    history.c = [{ role: "assistant", text: "Performance reply C" }];
    const samples = {
      firstProject: [] as number[],
      firstChat: [] as number[],
      switchProject: [] as number[],
      reopenProject: [] as number[],
      reopenChat: [] as number[],
    };
    async function waitUntil(ready: () => boolean) {
      const deadline = wallNow() + 2000;
      while (!ready() && wallNow() < deadline) await act(async () => pause(5));
      expect(ready()).toBe(true);
    }
    async function time(label: string, ready: () => boolean, result: number[]) {
      const start = wallNow();
      await press(label);
      await waitUntil(ready);
      result.push(wallNow() - start);
    }
    for (let iteration = 0; iteration < 24; iteration++) {
      const pair = { ...binding, token: "benchmark-" + iteration };
      // Suppress speculative warming to include a genuine client-cache miss.
      await act(async () => render({ pair, connected: false }));
      await waitUntil(() => Boolean(button(project.name)));
      await time(project.name, () => Boolean(button(a.name)), samples.firstProject);
      await time(
        a.name,
        () => host.textContent!.includes("Performance reply A"),
        samples.firstChat,
      );
      await press("打开会话目录");
      await press("所有项目");
      await time(otherProject.name, () => Boolean(button(c.name)), samples.switchProject);
      await press("返回");
      await time(project.name, () => Boolean(button(a.name)), samples.reopenProject);
      await time(
        a.name,
        () => host.textContent!.includes("Performance reply A"),
        samples.reopenChat,
      );
    }
    const percentiles = Object.fromEntries(
      Object.entries(samples).map(([key, values]) => {
        const sorted = values.toSorted((a, b) => a - b);
        const at = (q: number) => Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(1));
        return [key, { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) }];
      }),
    );
    console.log(JSON.stringify(percentiles));
    for (const result of Object.values(percentiles)) expect(result.p95).toBeLessThan(500);
  },
  45_000,
);

test("the drawer rechecks its cache after a failure and preserves the active chat and draft", async () => {
  await act(async () => render());
  await visit();
  await input("切换前的草稿");
  directory = async () => {
    throw Error("offline");
  };
  await press("打开会话目录");
  expect(host.textContent).toContain("刷新失败，显示上次列表");
  expect(button(b.name)).toBeDefined();
  directory = async () => Response.json({ threads: [] });
  await press("重试");
  expect(host.textContent).not.toContain("刷新失败");
  expect(host.textContent).toContain("暂无会话");
  expect(host.querySelector("header")?.textContent).toContain(a.name);
  expect(draftText()).toBe("切换前的草稿");
  directory = async () => {
    throw Error("offline again");
  };
  await press("关闭会话目录");
  await press("打开会话目录");
  expect(host.textContent).toContain("刷新失败，显示上次列表");
  expect(host.textContent).not.toContain("未能读取会话");
});

test("creates a conversation only when its first message is sent and can retry the directory", async () => {
  directory = async () => {
    throw Error("thread directory unavailable");
  };
  await act(async () => render());
  await press(project.name);
  await press("新建会话");
  expect(inputs.has("会话名称")).toBe(false);
  await input("放弃的草稿");
  await press("返回");
  expect(threadCreations).toHaveLength(0);
  expect(posts).toHaveLength(0);
  await press("新建会话");
  await input("这是首条消息\n后续正文仍然发送");
  expect(threadCreations).toHaveLength(0);
  await press("发送文字");
  expect(threadCreations).toHaveLength(1);
  expect(threadCreations[0].name).toBe("这是首条消息");
  expect(posts.map(({ thread, post }) => [thread, post.text])).toEqual([
    [a.id, "这是首条消息\n后续正文仍然发送"],
  ]);
  expect(host.querySelector("header")?.textContent).toContain("这是首条消息");
  await input("下一条消息的草稿");
  await press("打开会话目录");
  expect(host.textContent).toContain("未能读取会话");
  expect(host.textContent).not.toContain("显示上次列表");
  directory = async () => Response.json({ threads: [a, b] });
  await press("重试");
  expect(host.textContent).not.toContain("未能读取会话");
  expect(button(b.name)).toBeDefined();
  expect(draftText()).toBe("下一条消息的草稿");
  expect(posts).toHaveLength(1);
});

test("retries a lost creation receipt with the same operation and submits the first message once", async () => {
  const reply = createThread;
  createThread = vi
    .fn<typeof createThread>()
    .mockRejectedValueOnce(new Error("receipt lost"))
    .mockImplementation(reply);
  await act(async () => render());
  await press(project.name);
  await press("新建会话");
  const first = "🙂".repeat(25) + "\n首条正文";
  await input(first);
  await press("发送文字");
  expect(draftText()).toBe(first);
  expect(host.textContent).toContain("首条消息已保留");
  expect(posts).toHaveLength(0);
  await press("发送文字");
  expect(threadCreations).toHaveLength(2);
  expect(threadCreations[0]).toEqual(threadCreations[1]);
  expect(threadCreations[1].name).toBe("🙂".repeat(24));
  expect(posts.map(({ post }) => post.text)).toEqual([first]);
});

test("recovers a fresh chat via the HTTP receipt when the proxy drops the send reply and blocks WebSocket", async () => {
  sendPost = async () => {
    throw Error("gateway lost the POST response");
  };
  const progress = vi
    .fn<typeof readOperation>()
    .mockResolvedValueOnce(Response.json({ status: "pending", reply: "" }))
    .mockResolvedValueOnce(Response.json({ status: "completed", reply: "首条回复已确认" }));
  readOperation = progress;
  await act(async () => render());
  await press(project.name);
  await press("新建会话");
  await input("首条消息");
  await press("发送文字");
  const [{ post }] = posts;
  expect(host.textContent).toContain("送达待核实");
  await act(async () => sockets.at(-1)?.onclose?.({ code: 1006 }));
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(progress.mock.calls).toEqual(
    Array.from({ length: 2 }, () => [`/v1/threads/a/operations/${post.op}`]),
  );
  expect(host.textContent).toContain("首条回复已确认");
  expect(button("核对状态")).toBeUndefined();
  expect(storage.has(slotA)).toBe(false);
  expect(posts).toHaveLength(1);
  expect(sockets.flatMap((socket) => socket.frames)).toEqual([]);
  await input("现在可以发下一条");
  expect(button("发送文字")?.disabled).toBe(false);
});

test("the Projects scroll control stays actionable with automatic following disabled", async () => {
  history.a = [{ id: "end", role: "assistant", text: "最新一行" }];
  await act(async () => render({ follow: false }));
  await visit();
  await act(async () => {
    transcript.onLayout({ nativeEvent: { layout: { height: 100 } } });
    transcript.onContentSizeChange(300, 500);
    scroll(400, 500, 100);
    scroll(100, 500, 100);
  });
  expect(button("回到最新")).toBeDefined();
  scrollToEnd.mockClear();
  await act(async () => transcript.onContentSizeChange(300, 650));
  expect(scrollToEnd).not.toHaveBeenCalled();
  await press("回到最新");
  expect(scrollToEnd).toHaveBeenCalledOnce();
  await act(async () => scroll(550, 650, 100));
  expect(button("回到最新")).toBeUndefined();
  await act(async () => transcript.onContentSizeChange(300, 725));
  expect(scrollToEnd).toHaveBeenCalledOnce();
  expect(button("回到最新")).toBeDefined();
});

test("typing and streamed snapshots skip the settled part of a long transcript", async () => {
  history.a = Array.from({ length: 120 }, (_, n): TimelineLine[] => [
    { role: "user", text: `Question ${n}`, editKey: `edit-${n}` },
    {
      role: "assistant",
      id: `history-${n}`,
      text: `**Answer ${n}** with \`code\` and a list.\n\n- detail\n- example`,
    },
  ]).flat();
  await act(async () => render());
  await visit();

  async function sample(update: (n: number) => Promise<void>) {
    for (let n = 0; n < 5; n++) await update(n);
    groupRenders = messageRenders = commandRenders = 0;
    const timings: number[] = [];
    measureTranscript = true;
    for (let n = 5; n < 30; n++) {
      const start = wallNow();
      await update(n);
      timings.push(wallNow() - start);
    }
    measureTranscript = false;
    timings.sort((a, b) => a - b);
    return {
      groups: groupRenders,
      messages: messageRenders,
      commands: commandRenders,
      p95: Number(timings[Math.ceil(timings.length * 0.95) - 1].toFixed(2)),
    };
  }

  const typing = await sample((n) => input("draft ".padEnd(7 + n, "x")));
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  const command: Extract<TimelineLine, { role: "command" }> = {
    role: "command",
    id: "live-command",
    text: "status",
    command: "status",
    output: "done",
    status: "completed",
    exitCode: 0,
  };
  const streaming = await sample((n) =>
    act(async () => {
      vi.advanceTimersByTime(60);
      socket.deliver({
        status: "pending",
        reply: "",
        timeline: [
          command,
          {
            role: "assistant",
            id: "live-text",
            text: "long reply ".repeat(n + 1),
          },
        ],
      });
    }),
  );
  if (process.env.CODEXBUN_TRANSCRIPT_PERF === "1")
    console.info(JSON.stringify({ typing, streaming }));
  expect(host.textContent).toContain("long reply ".repeat(30).trimEnd());
  expect(typing).toMatchObject({ groups: 0, messages: 0, commands: 0 });
  expect(streaming).toMatchObject({ groups: 25, messages: 25, commands: 0 });
});

test("folds failed commands alongside successful commands and reveals unticketed desktop paths only on tap", async () => {
  const name = "新疆手抓饭到底有多好吃.docx";
  const href = `C:/Users/demo/Desktop/西瓜/${encodeURIComponent(name)}`;
  history.a = [
    { ...finishedCommand("first"), status: "failed", exitCode: 2 },
    finishedCommand("second"),
    {
      role: "assistant",
      text: `[${name}](${href})\n\n参考 [资料][doc] 和 [网站](https://example.org/a.pdf)\n\n[doc]: file:///C:/Desktop/report.xlsx`,
    },
  ];
  await act(async () => render());
  await visit();
  const reply = host.querySelector('[data-message="assistant"]')!;
  expect(reply.textContent?.split(name)).toHaveLength(2);
  expect(reply.textContent).not.toContain("C:/");
  expect(reply.textContent).toContain("report.xlsx");
  expect(reply.textContent).not.toContain("https://example.org/a.pdf");
  await press("网站");
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("https://example.org/a.pdf");
  await press("收起网址");
  await press(name);
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
    `C:/Users/demo/Desktop/西瓜/${name}`,
  );
  await press("复制文件路径");
  expect(copyMessage).toHaveBeenCalledWith(`C:/Users/demo/Desktop/西瓜/${name}`);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(reply.textContent).not.toContain("C:/");
  await press("report.xlsx");
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain("C:/Desktop/report.xlsx");
  await press("收起文件路径");
  expect(host.querySelector('[data-command="first"]')).toBeNull();
  await press("2 条命令");
  expect(host.querySelector('[data-command="first"]')).toBeTruthy();
});

test("selects reply text natively and scopes copy, dismissal and full selection to the active reply", async () => {
  const text = "第一段\n\n第二段\n\n```ts\nconst a = 1;\n```";
  history.a = [{ role: "assistant", text }];
  await act(async () => render());
  await visit();
  expect(
    [...host.querySelectorAll('[data-selectable="true"]')].map((element) => element.textContent),
  ).toEqual(expect.arrayContaining(["第一段", "第二段", "const a = 1;"]));
  await press("复制这段代码");
  expect(copyMessage).toHaveBeenLastCalledWith("const a = 1;");
  await press("更多操作");
  expect(button("编辑消息")).toBeUndefined();
  await press("取消");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await press("更多操作");
  await press("复制回复");
  expect(copyMessage).toHaveBeenLastCalledWith(text);
  await press("更多操作");
  await press("选择文本");
  expect(host.querySelector('[role="dialog"] [data-selectable="true"]')?.textContent).toBe(text);
  await press("返回");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("discloses web targets before opening, copies the actual URL and leaves non-web schemes inert", async () => {
  openWebUrl.mockClear();
  const url = "https://example.org/a?q=2#here";
  history.a = [
    { role: "user", text: `看看 ${url}` },
    {
      role: "assistant",
      text: `${url}\n\n[资料][ref] 和 [无效](javascript:noop)\n\n[ref]: ${url}`,
    },
  ];
  await act(async () => render());
  await visit();
  expect(button("无效")).toBeUndefined();
  await press("example.org");
  expect(openWebUrl).not.toHaveBeenCalled();
  await press("复制网址");
  expect(copyMessage).toHaveBeenLastCalledWith(url);
  await press(url);
  await press("收起网址");
  await press("资料");
  await press("打开网址");
  expect(openWebUrl).toHaveBeenCalledExactlyOnceWith(url);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test.each(["ios", "android"])(
  "reports a rejected web launch on %s and keeps copy available",
  async (os) => {
    platform.OS = os;
    const url = "https://example.org/unavailable";
    openWebUrl.mockRejectedValueOnce(new Error("launch denied"));
    showToast.mockClear();
    confirmAlert.mockClear();
    history.a = [{ role: "assistant", text: url }];
    try {
      await act(async () => render());
      await visit();
      await press("example.org");
      await press("打开网址");
      const failure = "无法打开网址，可复制后在浏览器中打开";
      if (os === "ios") {
        expect(confirmAlert).toHaveBeenCalledExactlyOnceWith(failure);
        expect(showToast).not.toHaveBeenCalled();
      } else {
        expect(showToast).toHaveBeenCalledExactlyOnceWith(failure, 0);
        expect(confirmAlert).not.toHaveBeenCalled();
      }
      expect(host.querySelector('[role="dialog"]')?.textContent).toContain(url);
      await press("复制网址");
      expect(copyMessage).toHaveBeenLastCalledWith(url);
      expect(host.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      platform.OS = "android";
    }
  },
);

function finishedCommand(id: string): Extract<TimelineLine, { role: "command" }> {
  return {
    role: "command",
    id,
    text: id,
    command: id,
    output: `Output ${id}`,
    status: "completed",
    exitCode: 0,
  };
}

test("prepending older history and overlapping live rows keeps the opened group and reading position", async () => {
  const cmd0 = finishedCommand("cmd-0");
  const cmd1 = finishedCommand("cmd-1");
  const cmd2 = finishedCommand("cmd-2");
  olderHistory = [{ role: "user", text: "Earlier question" }, cmd0];
  history.a = [
    cmd1,
    cmd2,
    { role: "user", text: "Historical question", editKey: "edit-history" },
    { role: "assistant", id: "old-answer", text: "Original answer" },
    { role: "user", text: "Newer desktop question" },
    { role: "assistant", id: "newer-answer", text: "Newer answer" },
  ];
  const visibleRows = () =>
    [...host.querySelectorAll("[data-command], [data-message]")].map(
      (node) => node.getAttribute("data-command") ?? node.getAttribute("aria-label"),
    );
  await act(async () => render());
  await visit();
  await press("2 条命令");
  expect(button("2 条命令")?.getAttribute("aria-expanded")).toBe("true");
  const originalQuestion = host.querySelector('[aria-label="Historical question"]');
  await act(async () => {
    transcript.onLayout({ nativeEvent: { layout: { height: 100 } } });
    transcript.onContentSizeChange(300, 500);
    scroll(400, 500, 100);
    scroll(120, 500, 100);
  });
  scrollToEnd.mockClear();
  await press("查看更早的消息");
  await act(async () => transcript.onContentSizeChange(300, 620));
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(button("3 条命令")?.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector('[aria-label="Historical question"]')).toBe(originalQuestion);
  expect(visibleRows()).toEqual([
    "Earlier question",
    "cmd-0",
    "cmd-1",
    "cmd-2",
    "Historical question",
    "Original answer",
    "Newer desktop question",
    "Newer answer",
  ]);

  await input("Start a fixture turn");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  await act(async () => {
    scroll(120, 620, 100);
    socket.deliver({
      status: "pending",
      reply: "",
      timeline: [
        { ...cmd2, output: "Updated command" },
        { role: "assistant", id: "inserted", text: "Inserted before the match" },
        { role: "assistant", id: "old-answer", text: "Updated answer" },
        { role: "assistant", id: "new-live-row", text: "Inserted after the match" },
      ],
    });
    transcript.onContentSizeChange(300, 800);
  });
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(button("3 条命令")?.getAttribute("aria-expanded")).toBe("true");
  expect(visibleRows()).toEqual([
    "Earlier question",
    "cmd-0",
    "cmd-1",
    "cmd-2",
    "Inserted before the match",
    "Historical question",
    "Updated answer",
    "Inserted after the match",
    "Newer desktop question",
    "Newer answer",
    "Start a fixture turn",
  ]);
  expect(host.querySelector('[data-command="cmd-2"]')?.textContent).toBe("Updated command");
  expect(host.querySelector('[data-command="cmd-2"]')?.getAttribute("data-pending")).toBe("true");
  expect(button("回到最新")).toBeDefined();
  expect(draftText()).toBe("");
});

test("memoized rows still update edit access, resource context, and file tickets", async () => {
  const ticketA = "a".repeat(36);
  const ticketB = "b".repeat(36);
  const href = "./example.txt";
  const answer = {
    role: "assistant",
    id: "file-answer",
    text: `[Open fixture file](${href})`,
    fileLinks: [{ href, ticket: ticketA }],
  } as const;
  history.a = [
    { role: "user", text: "Edit this question", editKey: "question-key" },
    { role: "user", text: "@demo-skill", resourceLabels: [{ ...skill, start: 0 }] },
    { ...answer, fileLinks: [...answer.fileLinks] },
  ];
  await act(async () => render());
  await visit();
  await press("编辑消息");
  expect(inputs.get("编辑消息内容")?.value).toBe("Edit this question");
  await press("取消");
  expect(host.querySelector("[data-reference]")?.getAttribute("data-browse")).toBe("true");
  await act(async () => render({ active: false }));
  expect(host.querySelector("[data-reference]")?.getAttribute("data-browse")).toBe("false");
  expect(button("编辑消息")?.disabled).toBe(true);
  await act(async () => render());
  history.a = [...history.a.slice(0, -1), { ...answer, fileLinks: [{ href, ticket: ticketB }] }];
  await press("刷新会话");
  await press("Open fixture file");
  expect(host.querySelector("[data-file-preview]")?.getAttribute("data-file-preview")).toBe(
    ticketB,
  );
});

test("legacy progress keeps the reply identity and formats Markdown at completion", async () => {
  await act(async () => render());
  await visit();
  await input("Legacy turn");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  const command = finishedCommand("legacy-command");
  const pending = { status: "pending", reply: "**legacy reply**", commands: [command] } as const;
  await act(async () => socket.deliver({ ...pending, commands: [...pending.commands] }));
  const reply = host.querySelector('[data-message="assistant"]');
  expect(reply?.textContent).toContain("**legacy reply**");
  expect(host.querySelector('[data-command="legacy-command"]')?.getAttribute("data-pending")).toBe(
    "true",
  );
  await act(async () =>
    socket.deliver({ ...pending, status: "completed", commands: [...pending.commands] }),
  );
  expect(host.querySelector('[data-message="assistant"]')).toBe(reply);
  expect(reply?.textContent).toBe("legacy reply");
  expect(host.querySelector('[data-command="legacy-command"]')?.getAttribute("data-pending")).toBe(
    "false",
  );
});

test("mobile selection submits Computer separately from ordinary resource handles", async () => {
  timelineMode = "request-approval";
  readCatalog = async () => Response.json({ models, allowFull: false, otherModes: true });
  await act(async () =>
    render({
      devicePermissions: {
        readProjects: true,
        allowFull: false,
        otherModes: true,
        approveRequests: true,
        createProject: false,
        createThread: true,
      },
    }),
  );
  await visit();
  await act(async () => composer().onFocus?.());
  const text = "查看 @com";
  await input(text);
  await act(async () => select(text.length));
  await press("选择电脑操控");
  await press("发送文字");
  expect(posts[0]?.post.options).toMatchObject({
    permissionMode: "request-approval",
    computerUse: true,
  });
  expect(posts[0].post.options).not.toHaveProperty("resourceHandles");
  expect(posts[0].post.text).toContain("查看 @Computer");
});

const question = {
  id: "170c20d8-e502-46f3-b65c-4bbf6e95e335",
  mode: "default" as const,
  questions: [
    {
      id: "target",
      header: "发布目标",
      question: "先发布到哪里？",
      options: [{ label: "先行环境", description: "仅供验证" }],
      allowOther: false,
    },
  ],
};
const planQuestion = {
  id: "f679c069-0c24-44aa-9413-f4c0e66a6f36",
  mode: "plan" as const,
  questions: [
    {
      ...question.questions[0],
      id: "__proto__",
      allowOther: true,
      placeholder: "例如：仅发布到内网验证环境",
      options: [{ label: "所有用户", description: "正式发布" }],
    },
    { id: "notes", header: "备注", question: "补充约束？", options: [], allowOther: true },
  ],
};

test("answers ordinary and plan questions without approval access or a new turn", async () => {
  let rows = [question, planQuestion];
  readQuestions = async () => Response.json(rows);
  const posted = vi.fn(async (_thread: string, body: unknown) => {
    const { id } = body as { id: string };
    rows = rows.filter((row) => row.id !== id);
    if (!rows.length) history.a = [{ role: "assistant", text: "原回合继续处理" }];
    return Response.json({ answered: true });
  });
  answerQuestion = posted;
  await act(async () => render());
  await visit();
  expect(host.querySelector("[data-approval-panel]")).toBeNull();
  expect(host.textContent).toContain("先发布到哪里？");
  expect(host.textContent).not.toContain("需要你回答");
  expect(host.textContent).not.toContain("1 / 1");
  expect(host.textContent).not.toContain("请勿输入密码");
  expect(button("查看下一题")).toBeUndefined();
  expect(button("上一题")).toBeUndefined();
  expect(host.textContent).toContain("1.");
  expect(host.textContent).toContain("仅供验证");
  expect(button("提交")?.disabled).toBe(true);
  await press("先行环境");
  expect(button("先行环境")?.getAttribute("aria-checked")).toBe("true");
  await press("提交");
  expect(posted).toHaveBeenNthCalledWith(1, "a", {
    id: question.id,
    answers: { target: "先行环境" },
  });
  expect(host.textContent).toContain("计划 · 发布目标");
  expect(host.querySelector('[aria-label="第 1 题，共 2 题。先发布到哪里？"]')).not.toBeNull();
  expect(inputs.get("自定义回答：发布目标")?.placeholder).toBe("例如：仅发布到内网验证环境");
  expect(host.textContent).not.toContain("补充约束？");
  expect(host.textContent).not.toContain("请勿输入密码");
  expect(button("下一题")?.disabled).toBe(true);
  expect(button("上一题")?.disabled).toBe(true);
  expect(button("查看下一题")?.disabled).toBe(true);
  await press("查看下一题");
  expect(host.querySelector('[aria-label="第 1 题，共 2 题。先发布到哪里？"]')).not.toBeNull();

  await press("所有用户");
  expect(button("查看下一题")?.disabled).toBe(false);
  await press("查看下一题");
  expect(host.querySelector('[aria-label="第 2 题，共 2 题。补充约束？"]')).not.toBeNull();
  expect(host.textContent).not.toMatch(/\b[12] \/ 2\b/u);
  expect(host.textContent).toContain("计划 · 备注");
  expect(host.textContent).toContain("补充约束？");
  expect(host.textContent).not.toContain("先发布到哪里？");
  expect(button("查看下一题")?.disabled).toBe(true);
  expect(button("提交")?.disabled).toBe(true);
  expect(inputs.get("自定义回答：备注")?.placeholder).toBe("填写回答");
  await act(async () => inputs.get("自定义回答：备注")!.onChangeText("支持回滚"));
  expect(button("提交")?.disabled).toBe(false);
  await press("上一题");
  expect(button("所有用户")?.getAttribute("aria-checked")).toBe("true");

  expect(inputs.get("自定义回答：发布目标")?.placeholder).toBe("例如：仅发布到内网验证环境");
  expect(button("下一题")?.disabled).toBe(false);
  expect(inputs.get("自定义回答：发布目标")).toMatchObject({
    multiline: true,
    submitBehavior: "newline",
    underlineColorAndroid: "transparent",
    style: expect.arrayContaining([
      expect.objectContaining({ minHeight: 64, maxHeight: 144, borderWidth: 0, outlineWidth: 0 }),
    ]),
  });
  const multilineAnswer = "仅 Android\n按分组发布";
  await act(async () => inputs.get("自定义回答：发布目标")!.onChangeText("  "));
  expect(button("查看下一题")?.disabled).toBe(true);
  await act(async () => inputs.get("自定义回答：发布目标")!.onChangeText(multilineAnswer));
  expect(button("查看下一题")?.disabled).toBe(false);
  await press("下一题");
  expect(inputs.get("自定义回答：备注")?.value).toBe("支持回滚");
  expect(host.querySelector('[data-input="自定义回答：发布目标"]')).toBeNull();
  await press("上一题");
  expect(button("所有用户")?.getAttribute("aria-checked")).toBe("false");
  expect(inputs.get("自定义回答：发布目标")?.value).toBe(multilineAnswer);
  await press("下一题");
  await act(async () => inputs.get("自定义回答：备注")!.onChangeText("  "));
  expect(button("提交")?.disabled).toBe(true);
  await act(async () => inputs.get("自定义回答：备注")!.onChangeText("  支持回滚  "));
  expect(posted).toHaveBeenCalledTimes(1);
  await press("提交");
  expect(posted).toHaveBeenNthCalledWith(2, "a", {
    id: planQuestion.id,
    answers: { ["__proto__"]: multilineAnswer, notes: "支持回滚" },
  });
  expect(button("提交")).toBeUndefined();
  expect(host.textContent).toContain("原回合继续处理");
  expect(posts).toEqual([]);
});

test("submits checked choices plus a custom choice and an explicit skipped field on mobile", async () => {
  const clarify = {
    ...question,
    questions: [
      {
        ...question.questions[0],
        options: [...question.questions[0].options, { label: "所有用户", description: "正式发布" }],
        placeholder: "补充目标范围",
        multiSelect: true,
        allowSkip: true,
        allowOther: true,
      },
      {
        id: "notes",
        header: "备注",
        question: "补充约束？",
        options: [],
        allowOther: true,
        allowSkip: true,
      },
    ],
  };
  let rows = [clarify];
  readQuestions = async () => Response.json(rows);
  const posted = vi.fn(async () => {
    rows = [];
    return Response.json({ answered: true });
  });
  answerQuestion = posted;
  await act(async () => render());
  await visit();
  expect(button("下一题")?.disabled).toBe(true);
  const card = host.querySelector('[data-testid="pending-question"]');
  expect(
    card?.querySelector<HTMLElement>('[aria-label="第 1 题，共 2 题。先发布到哪里？"]')?.style
      .fontWeight,
  ).toBe("600");
  expect(card?.textContent).not.toMatch(/发布目标|可多选|仅供验证|正式发布|其他/u);
  expect(button("先行环境")?.dataset.accessibilityHint).toBe("仅供验证");
  expect(inputs.get("自定义回答：发布目标")?.placeholder).toBe("补充目标范围");
  await press("先行环境");
  await press("所有用户");
  expect(button("先行环境")?.getAttribute("role")).toBe("checkbox");
  await act(async () => inputs.get("自定义回答：发布目标")!.onChangeText("内网验证"));
  await press("下一题");
  expect(button("提交")?.disabled).toBe(true);
  await press("跳过此题");
  expect(button("提交")?.disabled).toBe(false);
  await press("上一题");
  expect(button("先行环境")?.getAttribute("aria-checked")).toBe("true");
  expect(button("所有用户")?.getAttribute("aria-checked")).toBe("true");
  expect(inputs.get("自定义回答：发布目标")?.value).toBe("内网验证");
  await press("所有用户");
  await press("下一题");
  await press("提交");
  expect(posted).toHaveBeenCalledExactlyOnceWith("a", {
    id: clarify.id,
    answers: { target: ["先行环境", "内网验证"], notes: null },
  });
});

test("discovers desktop questions on a slow visible fallback, but not offline or in background", async () => {
  let rows: (typeof question)[] = [];
  const reads = vi.fn(async () => Response.json(rows));
  readQuestions = reads;
  await act(async () => render());
  await visit();
  expect(reads).toHaveBeenCalledTimes(1);
  rows = [question];
  await act(async () => vi.advanceTimersByTimeAsync(29_000));
  expect(reads).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(button("先行环境")).toBeDefined();
  expect(reads).toHaveBeenCalledTimes(2);
  await press("先行环境");
  await act(async () => render({ connected: false }));
  expect(button("提交")?.disabled).toBe(true);
  expect(host.textContent).toContain("连接已断开，恢复后可以回答。");
  await act(async () => render({ connected: false, active: false }));
  await act(async () => vi.advanceTimersByTimeAsync(90_000));
  expect(reads).toHaveBeenCalledTimes(2);
  await act(async () => render());
  expect(reads).toHaveBeenCalledTimes(3);
  expect(host.textContent).not.toContain("连接已断开，恢复后可以回答。");
  expect(button("先行环境")?.getAttribute("aria-checked")).toBe("true");
  expect(button("提交")?.disabled).toBe(false);

  rows = [];
  history.a = [
    {
      role: "activity",
      kind: "tool",
      status: "completed",
      id: "f123456789abcdef01234567",
      text: "已回答问题",
      answeredQuestion: [{ question: "选择发布环境？", answer: "仅本地验证" }],
    },
  ];
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(reads).toHaveBeenCalledTimes(4);
  expect(button("提交")).toBeUndefined();
  expect(button("已回答 1 个问题")?.getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("仅本地验证");
  await press("已回答 1 个问题");
  expect(host.textContent).not.toContain("仅本地验证");
  expect(posts).toHaveLength(0);
});

test("coalesces unchanged progress hints and keeps the original operation following after an answer", async () => {
  let rows: (typeof question)[] = [];
  const reads = vi.fn(async () => Response.json(rows));
  readQuestions = reads;
  answerQuestion = async () => {
    rows = [];
    return Response.json({ answered: true });
  };
  await act(async () => render());
  await visit();
  await input("执行这个任务");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  const hinted = { status: "pending" as const, reply: "", pendingQuestions: 1 };
  await act(async () => socket.deliver({ ...hinted, pendingQuestions: 0 }));
  expect(reads).toHaveBeenCalledTimes(1);
  rows = [question];
  await act(async () => {
    socket.deliver(hinted);
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(reads).toHaveBeenCalledTimes(2);
  expect(button("先行环境")).toBeDefined();
  await act(async () => {
    socket.deliver({ ...hinted, reply: "准备中" });
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(reads).toHaveBeenCalledTimes(2);
  await press("先行环境");
  await press("提交");
  await act(async () => socket.deliver({ status: "completed", reply: "同一回合完成" }));
  expect(host.textContent).toContain("同一回合完成");
  expect(posts).toHaveLength(1);
  expect(sockets.at(-1)).toBe(socket);
});

test("ignores late reads on thread switch and reconciles a desktop race without replaying the answer", async () => {
  const delayedRead = Promise.withResolvers<Response>();
  const delayedPost = Promise.withResolvers<Response>();
  let aReads = 0;
  let desktopAnswered = false;
  readQuestions = async (thread) =>
    thread !== "a"
      ? Response.json([planQuestion])
      : ++aReads === 1
        ? delayedRead.promise
        : Response.json(desktopAnswered ? [] : [question]);
  const posted = vi.fn(() => delayedPost.promise);
  answerQuestion = posted;
  await act(async () => render());
  await visit();
  await switchChat(b.name);
  await act(async () => delayedRead.resolve(Response.json([question])));
  expect(host.textContent).toContain("计划");
  expect(button("先行环境")).toBeUndefined();
  await switchChat(a.name);
  await press("先行环境");
  await press("提交");
  expect(button("正在提交…")?.disabled).toBe(true);
  await switchChat(b.name);
  await switchChat(a.name);
  expect(button("提交")).toBeUndefined();
  desktopAnswered = true;
  await act(async () => delayedPost.resolve(Response.json({}, { status: 409 })));
  expect(button("先行环境")).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(posted).toHaveBeenCalledTimes(1);
});

test("reconciles an uncertain answer and clears a transient read warning after recovery", async () => {
  let readsFail = false;
  let rows = [planQuestion];
  readQuestions = async () => {
    if (readsFail) throw new Error("offline");
    return Response.json(rows);
  };
  const posted = vi.fn(async () => {
    readsFail = true;
    throw new Error("answer response lost");
  });
  answerQuestion = posted;
  await act(async () => render());
  await visit();
  await press("所有用户");
  await press("下一题");
  await act(async () => inputs.get("自定义回答：备注")!.onChangeText("保留的答案"));
  await press("提交");
  expect(host.textContent).toContain("暂时无法核对待答问题");
  expect(button("提交")?.disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(59_000));
  expect(posted).toHaveBeenCalledTimes(1);
  readsFail = false;
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(host.textContent).not.toContain("暂时无法核对待答问题");
  expect(host.textContent).toContain("问题仍待回答");
  expect(inputs.get("自定义回答：备注")?.value).toBe("保留的答案");
  expect(button("提交")?.disabled).toBe(false);
  rows = [];
  await press("刷新会话");
  expect(host.textContent).not.toContain("问题仍待回答");
  expect(button("提交")).toBeUndefined();
  expect(posted).toHaveBeenCalledTimes(1);
});

test("opens answered bubbles by default and keeps a manual collapse through history reconciliation", async () => {
  const answered = {
    role: "activity" as const,
    kind: "tool" as const,
    status: "completed" as const,
    id: "f123456789abcdef01234567",
    text: "已回答问题",
    answeredQuestion: [
      { question: "发布给谁？", answer: "仅 Android\n按分组发布" },
      { question: "补充约束？", answer: "支持回滚" },
    ],
  };
  const answerText = "仅 Android\n按分组发布";
  await act(async () => render());
  await visit();
  await input("执行这个任务");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  await act(async () => socket.deliver({ status: "pending", reply: "", timeline: [answered] }));
  const disclosure = () => button("已回答 2 个问题");
  const userBubble = host.querySelector<HTMLElement>('[data-message="user"] [style*="max-width"]');
  expect(userBubble?.style.maxWidth).toBe("88%");
  expect(userBubble?.style.backgroundColor).toBe("rgb(242, 242, 243)");
  const checkBubble = () => {
    const control = disclosure();
    expect(control?.closest("[data-message]")).toBeNull();
    expect(control?.parentElement?.style).toMatchObject({
      alignSelf: "flex-end",
      maxWidth: userBubble?.style.maxWidth,
      backgroundColor: userBubble?.style.backgroundColor,
      borderRadius: userBubble?.style.borderRadius,
    });
  };
  checkBubble();
  expect(disclosure()?.getAttribute("aria-expanded")).toBe("true");
  const detailNodes = Array.from(disclosure()!.parentElement!.querySelectorAll("div"));
  const detail = (text: string) => detailNodes.find((node) => node.textContent === text);
  expect(detail(answered.answeredQuestion[0].question)?.style).toMatchObject({
    color: "rgb(98, 102, 117)",
    fontWeight: "",
  });
  expect(detail(answerText)?.style.color).toBe("rgb(32, 32, 31)");
  await press("已回答 2 个问题");
  expect(disclosure()?.getAttribute("aria-expanded")).toBe("false");
  expect(host.textContent).not.toContain(answerText);

  // A final snapshot may no longer contain the answer while its history read is pending.
  const historyRead = Promise.withResolvers<void>();
  timelineDelay = () => historyRead.promise;
  const reply = { id: "response", role: "assistant" as const, text: "继续处理" };
  history.a = [{ role: "user", text: "执行这个任务" }, answered, reply];
  await act(async () =>
    socket.deliver({ status: "completed", reply: reply.text, timeline: [reply] }),
  );
  expect(disclosure()).toBeUndefined();
  await act(async () => historyRead.resolve());
  expect(host.textContent?.match(/已回答 2 个问题/g)).toHaveLength(1);
  checkBubble();
  expect(disclosure()?.getAttribute("aria-expanded")).toBe("false");
  expect(host.textContent).not.toContain(answerText);
  await press("已回答 2 个问题");
  expect(host.textContent).toContain(answerText);
  expect(posts).toHaveLength(1);

  await switchChat(b.name);
  await switchChat(a.name);
  checkBubble();
  expect(disclosure()?.getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("支持回滚");
});

test("keeps queued drafts per conversation without sending on recovery", async () => {
  await act(async () => render());
  await visit();
  await input("first");
  await press("发送文字");
  await input("next draft");
  await press("加入待发送");
  expect(draftText()).toBe("");
  await switchChat(b.name);
  expect(host.textContent).not.toContain("next draft");
  await switchChat(a.name);
  const socket = await watch(posts[0].post.op);
  await act(async () => socket.deliver({ status: "completed", reply: "done" }));
  await press("取回编辑");
  expect(draftText()).toBe("next draft");
  expect(posts).toHaveLength(1);
});

test("renders closed paragraphs during streaming and retains partial text after interruption", async () => {
  await act(async () => render());
  await visit();
  await input("first");
  await press("发送文字");
  const socket = await watch(posts[0].post.op);
  await act(async () =>
    socket.deliver({ status: "pending", reply: "**ready**\n\n```ts\n\nunfinished" }),
  );
  expect(host.textContent).toContain("ready```ts");
  await act(async () => socket.deliver({ status: "interrupted", reply: "" }));
  expect(host.textContent).toContain("unfinished");
  expect(posts).toHaveLength(1);
});

test("local /status shows facts for the selected thread without submitting a message", async () => {
  models = [availableModel];
  timelineModels.a = { model: availableModel.id, effort: "high" };
  await act(async () => render());
  await visit();

  await input(" /status ");
  await press("运行 /status");
  const sheet = () =>
    host.querySelector('[aria-label="关闭会话状态"]')?.closest('[role="dialog"]')?.textContent;
  expect(sheet()).toContain("会话状态");
  expect(sheet()).toContain(project.name);
  expect(sheet()).toContain(a.name);
  expect(sheet()).toContain("消息同步已载入");
  expect(sheet()).not.toContain(availableModel.label);
  await press("发送设置");
  expect(sheet()).toContain(`模型${availableModel.label}`);
  expect(sheet()).toContain("推理强度高");
  expect(sheet()).toContain("发送权限只读");
  expect(draftText()).toBe("");
  expect(posts).toHaveLength(0);

  // Simulate a navigation event while the native modal is still open.
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="打开会话目录"]')!.click(),
  );
  expect(sheet()).toBeUndefined();
  await press(b.name);
  await input("/status");
  await press("运行 /status");
  expect(sheet()).toContain(b.name);
  expect(sheet()).not.toContain(a.name);
  expect(button("发送设置")?.getAttribute("aria-expanded")).toBe("false");
  await press("发送设置");
  expect(sheet()).not.toContain(availableModel.label);
  expect(sheet()).not.toContain("推理强度");
  await press("关闭会话状态");
  expect(sheet()).toBeUndefined();
  expect(posts).toHaveLength(0);
});

test("deactivation or revoked sharing closes mobile status and prevents submission", async () => {
  await act(async () => render());
  await visit();
  await input("/status");
  await press("运行 /status");
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();

  await act(async () => render({ active: false }));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await input("/status");
  expect(button("运行 /status")?.disabled).toBe(true);
  await press("运行 /status");
  expect(draftText()).toBe("/status");
  expect(posts).toHaveLength(0);

  await act(async () => render());
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await press("运行 /status");
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(a.name);
  await act(async () =>
    render({
      devicePermissions: {
        readProjects: false,
        allowFull: false,
        otherModes: false,
        approveRequests: false,
        createProject: false,
        createThread: false,
      },
    }),
  );
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(button("运行 /status")).toBeUndefined();
  expect(posts).toHaveLength(0);
});

const collaboratorSheet = () => host.querySelector('[role="dialog"]');
async function openStatus() {
  await input("/status");
  await press("运行 /status");
}

test("mobile status reads collaborators on demand and expands only the selected snapshot row", async () => {
  const initial = Promise.withResolvers<Response>();
  const refreshed = Promise.withResolvers<Response>();
  readCollaborators = vi
    .fn()
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(refreshed.promise);
  await act(async () => render());
  await visit();
  expect(collaboratorReads).toEqual([]);
  await openStatus();
  expect(collaboratorSheet()?.textContent).not.toContain("正在读取协作者");
  expect(button("刷新协作者")?.disabled).toBe(true);
  await press("刷新协作者");
  expect(collaboratorReads).toEqual([{ thread: "a", authorization: "Bearer synthetic" }]);

  const task = "[do not open](https://example.test)";
  const answer = "<b>untrusted answer</b>";
  await act(async () =>
    initial.resolve(
      Response.json([
        {
          name: "Peer",
          source: "native",
          state: "running",
          task,
          answer,
          effects: { files: 2, tools: 4, coverage: "partial" },
          partial: true,
          cancelRequested: true,
        },
        { name: "Peer", source: "a2a", state: "completed", historical: true, task: "old task" },
        { name: "No details", state: "unknown" },
      ]),
    ),
  );
  const rows = () =>
    collaboratorSheet()?.querySelectorAll<HTMLButtonElement>(
      'button[aria-expanded]:not([aria-label="发送设置"])',
    );
  expect(Array.from(rows() ?? [], (row) => row.textContent)).toEqual([
    "PeerCodex · 运行中 · 部分结果 · 已请求取消",
    "PeerA2A · 已完成 · 历史记录",
  ]);
  expect(collaboratorSheet()?.textContent).toContain("No details未知");
  expect(collaboratorSheet()?.textContent).not.toContain(task);
  await act(async () => rows()?.[0].click());
  expect(rows()?.[0].getAttribute("aria-expanded")).toBe("true");
  expect(rows()?.[1].getAttribute("aria-expanded")).toBe("false");
  expect(collaboratorSheet()?.textContent).toContain(task);
  expect(collaboratorSheet()?.textContent).toContain(answer);
  expect(collaboratorSheet()?.textContent).toContain("2 个文件 · 4 次工具执行 · 部分结果");
  expect(collaboratorSheet()?.querySelector("a, b")).toBeNull();
  expect(openWebUrl).not.toHaveBeenCalled();
  await press("刷新协作者");
  expect(collaboratorReads).toHaveLength(2);
  expect(rows()).toHaveLength(0);
  await act(async () =>
    refreshed.resolve(Response.json([{ name: "Peer", state: "running", task: "new task" }])),
  );
  expect(rows()?.[0].getAttribute("aria-expanded")).toBe("false");
  expect(collaboratorSheet()?.textContent).not.toContain("new task");
  await press("关闭会话状态");
  expect(collaboratorSheet()).toBeNull();
  expect(posts).toEqual([]);
});

test.each(["old host", "invalid response", "access refused", "network error"])(
  "collaborator %s keeps status and chat available, and can be retried manually",
  async (failure) => {
    readCollaborators = async () => {
      if (failure === "old host") return Response.json({}, { status: 404 });
      if (failure === "access refused") return Response.json({}, { status: 403 });
      if (failure === "network error") throw Error("network details");
      return Response.json([{ name: "Invalid collaborator", state: "not-a-state" }]);
    };
    await act(async () => render());
    await visit();
    await openStatus();
    expect(collaboratorSheet()?.textContent).toContain("无法读取协作者");
    expect(collaboratorSheet()?.textContent).toContain("消息同步已载入");
    expect(collaboratorSheet()?.textContent).not.toMatch(/Invalid collaborator|network details/);
    readCollaborators = async () => Response.json([]);
    await press("刷新协作者");
    expect(collaboratorSheet()?.textContent).toContain("暂无协作者");
    await press("关闭会话状态");
    await input("chat draft is still editable");
    expect(draftText()).toBe("chat draft is still editable");
    expect(posts).toEqual([]);
  },
);

test("collaborator reads are scoped to the selected thread and current pairing", async () => {
  const oldThread = Promise.withResolvers<Response>();
  const oldPair = Promise.withResolvers<Response>();
  readCollaborators = vi
    .fn()
    .mockReturnValueOnce(oldThread.promise)
    .mockImplementationOnce(async () => Response.json([{ name: "Peer B", state: "running" }]))
    .mockReturnValueOnce(oldPair.promise)
    .mockImplementationOnce(async () =>
      Response.json([{ name: "New pairing", state: "completed" }]),
    );
  await act(async () => render());
  await visit();
  await openStatus();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="打开会话目录"]')!.click(),
  );
  await press(b.name);
  await openStatus();
  await act(async () =>
    oldThread.resolve(Response.json([{ name: "Old thread", state: "failed" }])),
  );
  expect(collaboratorSheet()?.textContent).toContain("Peer B");
  expect(collaboratorSheet()?.textContent).not.toContain("Old thread");
  await press("刷新协作者");
  await act(async () => render({ pair: otherBinding }));
  await visit(b.name);
  await openStatus();
  await act(async () => oldPair.resolve(Response.json([{ name: "Old pairing", state: "failed" }])));
  expect(collaboratorSheet()?.textContent).toContain("New pairing");
  expect(collaboratorSheet()?.textContent).not.toContain("Old pairing");
  expect(collaboratorReads).toEqual([
    { thread: "a", authorization: "Bearer synthetic" },
    { thread: "b", authorization: "Bearer synthetic" },
    { thread: "b", authorization: "Bearer synthetic" },
    { thread: "b", authorization: "Bearer other-synthetic" },
  ]);
});

test("disconnect invalidates a collaborator read and only an eligible sheet reads on reconnect", async () => {
  await act(async () => render());
  await visit();
  await act(async () => render({ connected: false }));
  await openStatus();
  expect(collaboratorSheet()?.textContent).toContain("连接后可查看协作者");
  expect(button("刷新协作者")?.disabled).toBe(true);
  expect(collaboratorReads).toEqual([]);

  const stale = Promise.withResolvers<Response>();
  readCollaborators = () => stale.promise;
  await act(async () => render());
  expect(collaboratorReads).toHaveLength(1);
  await act(async () => render({ connected: false }));
  readCollaborators = async () => Response.json([{ name: "New snapshot", state: "completed" }]);
  await act(async () => render());
  await act(async () =>
    stale.resolve(Response.json([{ name: "Stale snapshot", state: "running" }])),
  );
  expect(collaboratorReads).toHaveLength(2);
  expect(collaboratorSheet()?.textContent).toContain("New snapshot");
  expect(collaboratorSheet()?.textContent).not.toContain("Stale snapshot");
  await act(async () => render({ visible: false }));
  expect(collaboratorSheet()).toBeNull();
  await act(async () => render());
  expect(collaboratorSheet()).toBeNull();
  expect(collaboratorReads).toHaveLength(2);
});

test("unchanged history follows desktop settings and releases only a confirmed model choice", async () => {
  models = [oldModel, availableModel];
  readCatalog = async () => Response.json({ models, allowFull: false, otherModes: true });
  timelineModel = { model: availableModel.id, effort: "low" };
  await act(async () =>
    render({
      devicePermissions: {
        readProjects: true,
        allowFull: false,
        otherModes: true,
        approveRequests: true,
        createProject: false,
        createThread: true,
      },
    }),
  );
  await visit();
  const settings = () => host.querySelector<HTMLElement>("[data-mode]")!.dataset;
  expect(settings().effort).toBe("low");
  timelineModel = { model: availableModel.id, effort: "high" };
  await act(async () => vi.advanceTimersByTimeAsync(800));
  await press("刷新会话");
  expect(settings().effort).toBe("high");
  timelineMode = "request-approval";
  await act(async () => vi.advanceTimersByTimeAsync(800));
  await press("刷新会话");
  expect(settings().mode).toBe("request-approval");
  await press(oldModel.label);
  timelineModel = { model: oldModel.id, effort: "low" };
  await act(async () => vi.advanceTimersByTimeAsync(800));
  await press("刷新会话");
  expect(settings().override).toBe(oldModel.id);
  sendPost = async () => Response.json({ status: "completed", reply: "ok" });
  await input("test");
  await press("发送文字");
  expect(posts[0].post.options).toMatchObject({
    model: oldModel.id,
    followSessionPermission: true,
  });
  await act(async () => vi.advanceTimersByTimeAsync(800));
  await press("刷新会话");
  expect(settings().override).toBeUndefined();
  timelineModel = { model: availableModel.id, effort: "medium" };
  await act(async () => vi.advanceTimersByTimeAsync(800));
  await press("刷新会话");
  expect(settings().model).toBe(availableModel.id);
});

test("completed work folds per answer without hiding image previews, failures or the final response", async () => {
  const work = { answer: "a".repeat(24), durationMs: 65500 };
  const other = { answer: "b".repeat(24), durationMs: 3000 };
  const preview = { href: "docs/result.png", ticket: "c".repeat(36) };
  history.a = [
    { ...finishedCommand("first"), work: { ...work, fold: true } },
    {
      role: "activity",
      id: "pic",
      status: "completed",
      text: "查看图片",
      kind: "tool",
      toolType: "imageView",
      imagePreview: preview,
    },
    { ...finishedCommand("bad"), status: "failed", exitCode: 1 },
    { role: "assistant", id: work.answer, text: "First answer", work },
    { role: "user", text: "again" },
    { ...finishedCommand("second"), work: { ...other, fold: true } },
    { role: "assistant", id: other.answer, text: "Second answer", work: other },
  ];
  await act(async () => render());
  await visit();
  expect(button("查看图片 result.png")?.querySelector("img")).toBeTruthy();
  expect(previewReads.map(({ body }) => JSON.parse(body))).toEqual([preview]);
  expect(host.textContent).toContain("First answer");
  expect(host.textContent).toContain("Second answer");
  expect(host.querySelector('[data-command="bad"]')).not.toBeNull();
  expect(host.querySelector('[data-command="first"]')).toBeNull();
  await press("用时 1m 5s");
  expect(host.querySelector('[data-command="first"]')).not.toBeNull();
  expect(host.querySelector('[data-command="second"]')).toBeNull();
  await press("用时 1m 5s");
  expect(host.querySelector('[data-command="first"]')).toBeNull();
  await press("查看图片 result.png");
  expect(host.querySelectorAll("img").length).toBe(2);
});

test("marks a manual refresh busy until the timeline settles without hiding history", async () => {
  history.a = [{ role: "assistant", text: "cached A body" }];
  await act(async () => render());
  await visit();
  const pending = Promise.withResolvers<void>();
  timelineDelay = () => pending.promise;
  const body = host.querySelector('[data-message="assistant"]')?.textContent;
  expect(body).toBeTruthy();
  await press("刷新会话");
  expect(host.querySelector('header[data-refreshing="true"]')).toBeTruthy();
  expect(host.textContent).toContain(body);
  await act(async () => pending.resolve());
  expect(host.querySelector('header[data-refreshing="false"]')).toBeTruthy();
});

test("refresh updates same-ID attachment preparation without adding visible status text", async () => {
  const file = {
    name: "report.pdf",
    mimeType: "application/octet-stream",
    preview: { href: "asset.pdf", ticket: "a".repeat(36) },
  };
  const row = { role: "assistant" as const, id: "c".repeat(24), text: "File attached" };
  const assign = (page: number) => {
    history.a = [
      {
        ...row,
        attachments: [{ ...file, preparation: { kind: "excerpt", range: { kind: "pdf", page } } }],
      },
      {
        id: "d".repeat(24),
        role: "user",
        text: "Please review",
        attachments: [
          {
            name: "unreadable.pdf",
            mimeType: file.mimeType,
            preparation: { kind: page === 1 ? "unavailable" : "reference" },
          },
        ],
      },
    ];
  };
  assign(1);
  await act(async () => render());
  await visit();
  expect(button("预览文件 report.pdf，已准备第 1 页的节选")).toBeDefined();
  expect(host.querySelector('[aria-label="unreadable.pdf，未能准备附件正文"]')).not.toBeNull();
  expect(button("预览文件 unreadable.pdf")).toBeUndefined();
  expect(host.textContent).not.toContain("已准备第");
  assign(2);
  await press("刷新会话");
  expect(button("预览文件 report.pdf，已准备第 1 页的节选")).toBeUndefined();
  expect(button("预览文件 report.pdf，已准备第 2 页的节选")).toBeDefined();
  expect(host.querySelector('[aria-label="unreadable.pdf，仅准备文件引用"]')).not.toBeNull();
  history.a = [{ ...row, attachments: [file] }];
  await act(async () => vi.advanceTimersByTimeAsync(800));
  await press("刷新会话");
  expect(button("预览文件 report.pdf")).toBeDefined();
});

test("keeps over-limit paste intact and re-enables send after editing", async () => {
  await act(async () => render());
  await visit();
  const text = "🐇".repeat(16384);
  await input(text + "字");
  expect(draftText()).toBe(text + "字");
  expect(button("发送文字")?.disabled).toBe(true);
  await input(text);
  expect(draftText()).toBe(text);
  expect(button("发送文字")?.disabled).toBe(false);
});
test("activity sheet rejects a retired thread and leaves the project list usable", async () => {
  const row = {
    id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    name: "Review",
    status: "question",
    at: 12,
  };
  index = async () => Response.json({ projects: [{ ...project, activities: [row] }] });
  await act(async () => render());
  await press("活动 (1)");
  const target = host.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-busy="false"]');
  expect(target?.textContent).toContain("等待回答");
  await act(async () => target!.click());
  expect(host.textContent).toContain("无法打开会话");
  await press("关闭");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(button(project.name)).toBeDefined();
});
