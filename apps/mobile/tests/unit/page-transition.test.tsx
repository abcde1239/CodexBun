// @vitest-environment jsdom
import { expect, test, vi } from "vite-plus/test";
import { PageTransition, MotionPreferences } from "../../src/shared/ui/MotionPreferences";
const fixture = await vi.hoisted(async () => ({
  ...(await (await import("../support/desktopReact")).loadDesktopReact()),
  start: vi.fn(),
  stop: vi.fn(),
  setValue: vi.fn(),
  change: (_reduced: boolean) => {},
}));
vi.mock("react", () => fixture.react);
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => true,
    addEventListener: (_: string, fn: (value: boolean) => void) => {
      fixture.change = fn;
      return { remove: () => {} };
    },
  },
  Animated: {
    View: ({ children }: { children: React.ReactNode }) => children,
    Value: class {
      setValue = fixture.setValue;
      interpolate() {
        return 1;
      }
    },
    timing: () => ({ start: fixture.start, stop: fixture.stop }),
  },
}));
test("only navigation restarts transitions and reduced motion immediately restores the page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = fixture.dom.createRoot(document.createElement("div"));
  const { act } = fixture.react;
  const render = (route: string, text: string) =>
    root.render(
      <MotionPreferences>
        <PageTransition route={route} style={{ flex: 1 }}>
          {text}
        </PageTransition>
      </MotionPreferences>,
    );
  try {
    await act(async () => render("a", "draft"));
    expect(fixture.start).not.toHaveBeenCalled();
    act(() => fixture.change(false));
    expect(fixture.start).not.toHaveBeenCalled();
    act(() => render("a2", "interrupted"));
    act(() => render("b", "partial"));
    act(() => render("b", "complete"));
    expect(fixture.start).toHaveBeenCalledTimes(2);
    expect(fixture.stop).toHaveBeenCalledTimes(1);
    act(() => fixture.change(true));
    expect(fixture.stop).toHaveBeenCalledTimes(2);
    expect(fixture.setValue).toHaveBeenLastCalledWith(1);
    act(() => render("c", "next"));
    expect(fixture.start).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
