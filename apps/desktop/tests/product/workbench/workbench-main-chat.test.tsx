// @vitest-environment jsdom
import { editTextarea } from "../../support/editTextarea";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { test, expect, vi } from "vite-plus/test";
import { Home } from "@renderer/features/home/components/Home";

vi.mock("@renderer/features/threads/components/Chat", () => ({
  Chat: ({
    navigationPending,
    route,
  }: {
    navigationPending: boolean;
    route: { foreground: boolean };
  }) =>
    route.foreground && (
      <form className="composer">
        <textarea disabled={navigationPending} />
      </form>
    ),
}));

test.each([
  { narrow: true, expanded: false },
  { narrow: false, expanded: true },
])(
  "revealing main chat preserves the side draft and selected tab (%o)",
  async ({ narrow, expanded }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const noop = vi.fn();
    const props: ComponentProps<typeof Home> = {
      workspace: { name: "demo", path: "demo" },
      desktop: true,
      loading: false,
      selecting: false,
      switching: false,
      busy: false,
      selectionVersion: 0,
      error: "",
      navigationLock: "",
      navigationError: "",
      projectsError: "",
      projectsLoaded: true,
      registeredProjectCount: 1,
      projects: [],
      navigation: { activeThreadId: null, threads: [] },
      choose: noop,
      chooseForNewChat: noop,
      refresh: noop,
      setNavigationLock: noop,
      projectNavigationLock: "",
      setProjectNavigationLock: noop,
      refreshProjects: noop,
      onOpenProject: noop,
      onActivate: noop,
      activate: noop,
    };
    // jsdom has no CSS layout. Mirror the visibility predicate of our two pane layouts.
    const layout = vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
      this: HTMLElement,
    ) {
      const surfaces = this.closest<HTMLElement>(".project-surfaces");
      const mainHidden =
        this.closest("#main-chat-pane") &&
        (surfaces?.dataset.toolsExpanded === "true" ||
          (narrow && surfaces?.dataset.toolsOpen === "true"));
      return (mainHidden ? [] : [new DOMRect(0, 0, 100, 100)]) as unknown as DOMRectList;
    });
    const render = (extra: Partial<typeof props> = {}) =>
      act(async () => root.render(<Home {...props} {...extra} />));
    const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
    const click = (selector: string) => act(() => get<HTMLButtonElement>(selector).click());
    try {
      await render();
      click(".project-tools-toggle");
      click(".tools-cards button:first-child");
      if (expanded) click(".tools-expand");
      const side = get<HTMLTextAreaElement>(".project-tools textarea");
      act(() => {
        editTextarea(side, "draft kept across new chat");
      });
      const finish = vi.fn();
      const mainChatReveal = { finish };
      await render({ mainChatReveal, selectionVersion: 1, busy: true, switching: true });
      expect(get(".project-surfaces").dataset.toolsExpanded).toBe("false");
      expect(get(".project-tools").hidden).toBe(narrow);
      const main = get<HTMLTextAreaElement>("#main-chat-pane textarea");
      expect(main.disabled).toBe(true);
      expect(document.activeElement).not.toBe(main);
      expect(finish).not.toHaveBeenCalled();
      await render({ mainChatReveal, selectionVersion: 1 });
      expect(document.activeElement).toBe(main);
      expect(finish).toHaveBeenCalledOnce();
      if (narrow) click(".project-tools-toggle");
      expect(get("[data-tool=sidechat]").getAttribute("aria-selected")).toBe("true");
      expect(get(".project-tools textarea")).toBe(side);
      expect(side.value).toBe("draft kept across new chat");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      layout.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);
