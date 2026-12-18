// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { SidebarHeader } from "@renderer/features/app/components/sidebar/SidebarHeader";
import type { ChatBodyHit, ChatBodySearchPage } from "@shared/conversation/chatBodySearch";

const searchChatBodies = vi.hoisted(() => vi.fn());
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { searchChatBodies, listChatDirectory: async () => [] } }),
}));
const projects = [
  { name: "Sample Alpha", path: "/alpha" },
  { name: "Sample Beta", path: "/private-path" },
];
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const callbacks = {
  onOpenProject: vi.fn(),
  onActivate: vi.fn(),
};
function render(overrides: Partial<ComponentProps<typeof SidebarHeader>> = {}) {
  return act(async () =>
    root.render(
      <SidebarHeader
        desktop
        workspace={projects[0]}
        projects={projects}
        navigation={{
          activeThreadId: "a",
          threads: [
            { id: "a", title: "Current" },
            { id: "b", title: "Sample plan" },
          ],
        }}
        locked={false}
        {...callbacks}
        {...overrides}
      />,
    ),
  );
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  searchChatBodies.mockReset();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function button(name: string) {
  const element = [...container.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === name,
  );
  if (!element) throw new Error(`Missing button: ${name}`);
  return element;
}
function click(name: string) {
  return act(async () => button(name).click());
}
function query(text: string) {
  const input = container.querySelector("input")!;
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("desktop brand has no product switcher or project-management popup", async () => {
  await render();
  const brand = container.querySelector(".sidebar-brand");
  expect(brand?.tagName).toBe("STRONG");
  expect(brand?.textContent).toBe("CodexBun");
  expect(container.querySelector(".sidebar-brand-panel")).toBeNull();
  expect(button("搜索项目和会话").getAttribute("aria-expanded")).toBe("false");
});

test("search matches registered names and active-project thread titles, not paths; routes each result once", async () => {
  await render();
  await click("搜索项目和会话");
  expect(document.activeElement).toBe(container.querySelector("input"));
  await query("private-path");
  expect(container.querySelector('.sidebar-search-panel [role="status"]')?.textContent).toBe(
    "没有匹配结果",
  );
  await query("  sAMpLe  ");
  expect(button("Sample Alpha（当前项目）").disabled).toBe(true);
  await click("Sample Beta");
  expect(callbacks.onOpenProject.mock.calls).toEqual([["/private-path"]]);
  expect(container.querySelector("input")).toBeNull();
  await click("搜索项目和会话");
  await query("plan");
  await click("Sample plan");
  expect(callbacks.onActivate.mock.calls).toEqual([["b"]]);
  expect(document.activeElement).toBe(button("搜索项目和会话"));
});

test("busy disables project and thread actions, not inspection; Escape restores focus and outside clicks dismiss", async () => {
  await render({ locked: true });
  await click("搜索项目和会话");
  await query("sample");
  expect(button("Sample plan").disabled).toBe(true);
  expect(button("Sample Beta").disabled).toBe(true);
  await click("Sample Beta");
  expect(callbacks.onOpenProject).not.toHaveBeenCalled();
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(container.querySelector("input")).toBeNull();
  expect(document.activeElement).toBe(button("搜索项目和会话"));
  await click("搜索项目和会话");
  await act(async () => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(button("搜索项目和会话").getAttribute("aria-expanded")).toBe("false");
});

test("preview shows the brand without desktop controls", async () => {
  await render({ desktop: false, workspace: null });
  expect(container.textContent).toBe("CodexBun");
  expect(container.querySelector("button")).toBeNull();
});

test("body search discards old requests, pages results and opens the exact projectless hit", async () => {
  vi.useFakeTimers();
  const stale = Promise.withResolvers<ChatBodySearchPage>();
  const hit: ChatBodyHit = {
    workspacePath: "local-chat:",
    projectName: "无项目",
    threadId: "local-thread",
    turnId: "older",
    title: "A saved local chat",
    snippet: { before: "before ", match: "needle", after: " after" },
  };
  searchChatBodies.mockImplementation(async ({ kind, query }) => {
    if (kind === "cancel") return null;
    if (kind === "next") return { hits: [hit], more: false, partial: ["unavailable"] };
    if (query === "stale") return stale.promise;
    return { hits: [], more: true, partial: [] };
  });
  const open = vi.fn(async () => true);
  try {
    await render({ onBodyHit: open });
    await click("搜索项目和会话");
    await click("搜索会话正文");
    await query("stale");
    await act(async () => vi.advanceTimersByTimeAsync(180));
    const staleId = searchChatBodies.mock.calls[0][0].id;
    await query("needle");
    await act(async () => vi.advanceTimersByTimeAsync(180));
    expect(searchChatBodies).toHaveBeenCalledWith(
      { kind: "cancel", id: staleId },
      expect.anything(),
    );
    await act(async () =>
      stale.resolve({
        hits: [{ ...hit, title: "Ignored stale hit" }],
        more: false,
        partial: [],
      }),
    );
    expect(container.textContent).not.toContain("Ignored stale hit");
    await click("继续搜索更早的记录");
    expect(container.querySelector("mark")?.textContent).toBe("needle");
    expect(container.textContent).toContain("部分会话或历史页不可用");
    const result = container.querySelector<HTMLButtonElement>(".sidebar-body-hit")!;
    await act(async () => result.click());
    expect(open).toHaveBeenCalledExactlyOnceWith(hit);
    expect(container.querySelector("input")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
