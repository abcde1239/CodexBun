// @vitest-environment jsdom
import type { CSSProperties, ReactNode } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  ReturnToLatest,
  useTranscriptScroll,
} from "../../src/features/transcript/TranscriptScroll";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);
vi.mock("react-native", () => ({
  StyleSheet: {
    create: (styles: object) => styles,
    hairlineWidth: 1,
    absoluteFill: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
  },
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  View: ({
    children,
    pointerEvents,
    style,
  }: {
    children: ReactNode;
    pointerEvents: string;
    style: CSSProperties;
  }) => (
    <div style={style} data-pointer-events={pointerEvents}>
      {children}
    </div>
  ),
}));
vi.mock("../../src/shared/ui/Controls", () => ({
  usePalette: () => ({}),
  ControlPressable: (props: {
    accessibilityRole: string;
    accessibilityLabel: string;
    children: ReactNode;
    onPress: () => void;
  }) => (
    <button
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));

const { act } = desktop.react;
const scrollToEnd = vi.fn();
let current: ReturnType<typeof useTranscriptScroll>;
let host: HTMLElement;
let root: ReturnType<typeof desktop.dom.createRoot>;

function Fixture({ follow }: { follow: boolean }) {
  current = useTranscriptScroll({ ready: true, follow, bottomPadding: 18 });
  return current.showReturnToLatest && <ReturnToLatest onPress={current.returnToLatest} />;
}

function arrange(follow = true) {
  act(() => root.render(<Fixture follow={follow} />));
  Object.assign(current.scrollProps.ref, { current: { scrollToEnd } });
  viewport(400);
  grow(1000);
  scroll(600, 1000);
  scrollToEnd.mockClear();
}

function viewport(height: number) {
  act(() =>
    current.scrollProps.onLayout({ nativeEvent: { layout: { height } } } as LayoutChangeEvent),
  );
}

function grow(height: number) {
  act(() => current.scrollProps.onContentSizeChange(400, height));
}

function scroll(offset: number, content: number, height = 400) {
  act(() =>
    current.scrollProps.onScroll({
      nativeEvent: {
        contentOffset: { y: offset },
        contentSize: { height: content },
        layoutMeasurement: { height },
      },
    } as NativeSyntheticEvent<NativeScrollEvent>),
  );
}

const button = () => host.querySelector<HTMLButtonElement>('button[aria-label="回到最新"]');

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = desktop.dom.createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  scrollToEnd.mockClear();
});

test("the visible tail ignores bottom padding and the overlay stays available during streaming and viewport changes", () => {
  arrange();
  scroll(582, 1000);
  expect(button()).toBeNull();
  scroll(570, 1000);
  expect(button()?.parentElement?.dataset.pointerEvents).toBe("box-none");
  expect(button()?.parentElement?.style.position).toBe("absolute");
  expect(button()?.parentElement?.style.bottom).toBe("0px");
  grow(1080);
  viewport(160);
  scroll(570, 1080, 160);
  viewport(400);
  expect(button()).not.toBeNull();
  expect(scrollToEnd).not.toHaveBeenCalled();
  scroll(680, 1080);
  expect(button()).toBeNull();
  grow(1130);
  expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
});

test.each([true, false])(
  "one explicit return respects the existing follow setting (%s)",
  (follow) => {
    arrange(follow);
    scroll(300, 1000);
    act(() => button()?.click());
    expect(scrollToEnd).toHaveBeenCalledExactlyOnceWith({ animated: false });
    scroll(300, 1000);
    scroll(600, 1000);
    expect(button()).toBeNull();
    grow(1120);
    expect(scrollToEnd).toHaveBeenCalledTimes(follow ? 2 : 1);
    expect(button() !== null).toBe(!follow);
  },
);

test("a stream update during a manual jump does not enable follow", () => {
  arrange(false);
  scroll(300, 1000);
  act(() => button()?.click());
  grow(1120);
  scroll(600, 1000);
  expect(scrollToEnd).toHaveBeenCalledExactlyOnceWith({ animated: false });
  expect(button()).not.toBeNull();
  act(() => button()?.click());
  scroll(720, 1120);
  expect(button()).toBeNull();
});

test("a user drag pauses a jump and prepending history uses a native visible anchor", () => {
  arrange();
  grow(1250);
  act(() => current.scrollProps.onScrollBeginDrag());
  scroll(500, 1250);
  expect(button()).not.toBeNull();
  scrollToEnd.mockClear();

  act(() => current.pauseFollowing());
  grow(1500);
  scroll(750, 1500);
  expect(current.scrollProps.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(button()).not.toBeNull();
});

test("a temporary keyboard resize cannot resume a paused transcript", () => {
  arrange();
  scroll(420, 1000);
  viewport(580);
  scroll(420, 1000, 580);
  viewport(400);
  grow(1080);
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(button()).not.toBeNull();
  scroll(680, 1080);
  grow(1120);
  expect(scrollToEnd).toHaveBeenCalledTimes(1);
});

test("dragging up within the bottom padding stops the next streamed jump", () => {
  arrange();
  act(() => current.scrollProps.onScrollBeginDrag());
  scroll(592, 1000);
  expect(current.atEnd.current).toBe(true);
  act(() =>
    current.scrollProps.onScrollEndDrag({
      nativeEvent: { contentOffset: { y: 592 } },
    } as NativeSyntheticEvent<NativeScrollEvent>),
  );
  grow(1080);
  expect(scrollToEnd).not.toHaveBeenCalled();
  expect(button()).not.toBeNull();
});
