// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import type { ChatEntry } from "@codexbun/mobile-protocol/chats";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DirectoryList } from "../../native/DirectoryList";

const desktop = await vi.hoisted(async () => ({
  react: await vi.importActual<typeof import("react")>(
    "../../../desktop/node_modules/react/index.js",
  ),
  dom: await vi.importActual<{
    createRoot: (host: HTMLElement) => { render: (node: ReactNode) => void; unmount: () => void };
  }>("../../../desktop/node_modules/react-dom/client.js"),
  scheme: "light",
  reducedMotion: false,
  viewport: (_width: number) => {},
  content: (_width: number) => {},
  scrollToEnd: vi.fn(),
  changeQuery: (_query: string) => {},
}));
vi.mock("react", () => desktop.react);
vi.mock("../../native/MotionPreferences", () => ({
  useReducedMotion: () => desktop.reducedMotion,
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  useColorScheme: () => desktop.scheme,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: (props: {
    children: ReactNode;
    style?: { color?: string };
    accessibilityLiveRegion?: "polite";
  }) => (
    <span aria-live={props.accessibilityLiveRegion} data-color={props.style?.color}>
      {props.children}
    </span>
  ),
  Pressable: (props: {
    children: ReactNode;
    accessibilityLabel?: string;
    accessibilityState?: { busy?: boolean; selected?: boolean };
    disabled?: boolean;
    onPress: () => void;
    onHoverIn?: () => void;
    onHoverOut?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-busy={props.accessibilityState?.busy}
      aria-selected={props.accessibilityState?.selected}
      disabled={props.disabled}
      onClick={props.onPress}
      onMouseOver={props.onHoverIn}
      onMouseOut={props.onHoverOut}
    >
      {props.children}
    </button>
  ),
  ScrollView: (props: {
    children: ReactNode;
    ref: { current: { scrollToEnd: typeof desktop.scrollToEnd } };
    onLayout: (event: { nativeEvent: { layout: { width: number } } }) => void;
    onContentSizeChange: (width: number) => void;
  }) => {
    desktop.react.useImperativeHandle(props.ref, () => ({ scrollToEnd: desktop.scrollToEnd }));
    desktop.viewport = (width) => props.onLayout({ nativeEvent: { layout: { width } } });
    desktop.content = props.onContentSizeChange;
    return <span data-scroll-title>{props.children}</span>;
  },
  TextInput: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (query: string) => void;
  }) => {
    desktop.changeQuery = props.onChangeText;
    return <input aria-label={props.accessibilityLabel} value={props.value} readOnly />;
  },
  FlatList: (props: {
    data: ChatEntry[];
    keyExtractor: (item: ChatEntry) => string;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent?: ReactNode;
    renderItem: (row: { item: ChatEntry; index: number }) => ReactNode;
  }) => (
    <>
      {props.ListHeaderComponent}
      {props.data.length
        ? props.data.map((item, index) => (
            <div key={props.keyExtractor(item)}>{props.renderItem({ item, index })}</div>
          ))
        : props.ListEmptyComponent}
    </>
  ),
}));
vi.mock("../../native/LoadingSkeleton", () => ({
  LoadingSkeleton: ({ label }: { label: string }) => <div>{label}</div>,
}));

const { act } = desktop.react;
const cached = [{ id: "chat", name: "Alpha" }];
let host: HTMLElement;
let root: ReturnType<typeof desktop.dom.createRoot>;

function render(props: Partial<ComponentProps<typeof DirectoryList>>) {
  act(() => root.render(<DirectoryList rows={[]} onSelect={() => {}} {...props} />));
}

function retry() {
  return [...host.querySelectorAll("button")].find((button) => button.textContent === "重试");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = desktop.dom.createRoot(host);
  desktop.scheme = "light";
  desktop.reducedMotion = false;
  desktop.scrollToEnd.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("reveals only overflowing hovered chat titles and respects reduced motion", () => {
  vi.useFakeTimers();
  render({ rows: cached });
  const row = host.querySelector('button[aria-label="Alpha"]')!;
  const hover = (active: boolean) =>
    row.dispatchEvent(new MouseEvent(active ? "mouseover" : "mouseout", { bubbles: true }));
  expect(host.querySelector("[data-scroll-title]")).toBeNull();
  act(() => {
    hover(true);
  });
  act(() => {
    desktop.viewport(140);
    desktop.content(100);
    vi.advanceTimersByTime(400);
  });
  expect(desktop.scrollToEnd).not.toHaveBeenCalled();
  act(() => {
    desktop.content(240);
    vi.advanceTimersByTime(400);
  });
  expect(desktop.scrollToEnd).toHaveBeenCalledExactlyOnceWith({ animated: true });
  act(() => {
    hover(false);
  });
  expect(host.querySelector("[data-scroll-title]")).toBeNull();
  desktop.reducedMotion = true;
  render({ rows: cached });
  act(() => {
    hover(true);
  });
  expect(host.querySelector("[data-scroll-title]")).toBeNull();
});

test.each([
  ["light", "#a43b32"],
  ["dark", "#ffa599"],
])(
  "an inline failure keeps cached rows usable and stops repeated retry while loading in %s mode",
  (scheme, color) => {
    desktop.scheme = scheme;
    const onRetry = vi.fn();
    const onSelect = vi.fn();
    const props = { rows: cached, onRetry, onSelect, selected: "chat" };
    render({ ...props, readStatus: "failed-with-cache" });
    const status = host.querySelector('[aria-live="polite"]');
    expect(status?.textContent).toBe("刷新失败，显示上次列表");
    expect(status?.getAttribute("data-color")).toBe(color);
    act(() => retry()?.click());
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-selected="true"]')?.click());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("chat");

    render({ ...props, readStatus: "failed-with-cache", loading: true });
    expect(retry()?.getAttribute("aria-busy")).toBe("true");
    expect(retry()?.disabled).toBe(true);
    act(() => retry()?.click());
    expect(onRetry).toHaveBeenCalledOnce();

    render({ ...props, readStatus: "ready" });
    expect(retry()).toBeUndefined();
    expect(host.textContent).toBe("Alpha");
  },
);

test("first load, both empty-snapshot states, and search no-match use their own messages", () => {
  const onRetry = vi.fn();
  render({ loading: true, onRetry });
  expect(host.textContent).toBe("正在读取会话…");
  render({ readStatus: "failed-without-cache", onRetry });
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("未能读取会话");
  expect(host.textContent).toContain("请确认手机网络可用");
  expect(retry()?.disabled).toBe(false);
  render({ readStatus: "failed-with-cache", onRetry });
  expect(host.textContent).toBe("刷新失败，显示上次列表重试");
  render({ readStatus: "ready", onRetry });
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("暂无会话");
  expect(host.textContent).toContain("在电脑端打开一个会话后回来刷新");
  expect(retry()).toBeUndefined();

  render({ rows: cached, readStatus: "ready", onRetry });
  act(() => desktop.changeQuery("does not match"));
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("没有匹配的会话");
  expect(retry()).toBeUndefined();
  render({ readStatus: "failed-without-cache", onRetry });
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe("does not match");
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("未能读取会话");
});

test.each([
  [false, "搜索会话", "没有匹配的会话"],
  [true, "搜索项目", "没有匹配的项目"],
] as const)("search results stay current while typing (project=%s)", (project, label, noMatch) => {
  vi.useFakeTimers();
  const onSelect = vi.fn();
  const rows = [...cached, { id: "beta", name: "Beta" }];
  render({ project, rows, onSelect, selected: "chat", readStatus: "ready" });
  const input = host.querySelector<HTMLInputElement>("input")!;
  const row = (name: string) =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === name);

  act(() => desktop.changeQuery("alp"));
  act(() => {
    vi.advanceTimersByTime(150);
  });
  expect(row("Alpha")?.getAttribute("aria-selected")).toBe("true");
  expect(input.getAttribute("aria-label")).toBe(label);

  act(() => desktop.changeQuery("missing"));
  expect(input.value).toBe("missing");
  act(() => row("Alpha")?.click());
  expect(onSelect).not.toHaveBeenCalled();
  expect(row("Alpha")).toBeUndefined();
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe(noMatch);

  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')?.click());
  expect(input.value).toBe("");
  expect(row("Alpha")?.getAttribute("aria-selected")).toBe("true");
  expect(row("Beta")).toBeDefined();
  expect(onSelect).not.toHaveBeenCalled();

  act(() => desktop.changeQuery(" BEta "));
  expect(host.querySelector("input")).toBe(input);
  expect(host.querySelector('[aria-live="polite"]')).toBeNull();
  expect(row("Alpha")).toBeUndefined();
  act(() => row("Beta")?.click());
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("beta");

  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="清除搜索"]')?.click());
  expect(input.value).toBe("");
  expect(row("Alpha")?.getAttribute("aria-selected")).toBe("true");
  expect(row("Beta")).toBeDefined();
  act(() => {
    vi.advanceTimersByTime(150);
  });
  expect(row("Alpha")).toBeDefined();
  expect(row("Beta")).toBeDefined();
});
