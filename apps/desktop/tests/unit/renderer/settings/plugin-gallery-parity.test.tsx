// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import type { ManagedResource } from "@shared/resources/resourceManagement";
import { PluginPage } from "@renderer/features/settings/components/extensions/PluginPage";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";

const { listManagedResources, changeManagedResource } = vi.hoisted(() => ({
  listManagedResources: vi.fn(),
  changeManagedResource: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { listManagedResources, changeManagedResource } }),
  isDesktop: true,
}));

test("Customize searches independently and exposes its gallery, Add and Skills controls", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom lacks the native dialog methods. Edge parity checks exercise actual modal focus.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
        this.querySelector<HTMLInputElement>("input")?.focus();
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const publicRow: ManagedResource = {
    title: "Public fixture",
    key: "public-fixture",
    source: "public-fixture@fixture",
    category: "Fixture category",
    description: "Review the Node.js workspace. Check the result.",
    starterPrompt: "Review this fixture",
    state: "enabled",
    installed: true,
  };
  const personalRow = {
    ...publicRow,
    title: "Personal fixture",
    description: "Connects to private infrastructure. See https://internal.example/Private.",
    key: "personal-fixture",
    origin: "personal",
    installed: false,
    state: "available",
  };
  listManagedResources.mockImplementation(async ({ group }) => ({
    entries: group === "market" ? [publicRow, personalRow] : group === "plugins" ? [publicRow] : [],
    partial: false,
  }));
  changeManagedResource.mockRejectedValueOnce(new Error("private diagnostic"));
  changeManagedResource.mockResolvedValue(undefined);
  publishResourceChange();
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => (element.getAttribute("aria-label") ?? element.textContent?.trim()) === name,
    )!;
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
  const click = (element: HTMLElement) => act(async () => element.click());
  const type = (element: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        element,
        value,
      );
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const escape = (element: HTMLElement) =>
    act(async () =>
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
  const onBack = vi.fn();
  const onUsePrompt = vi.fn();
  const main = () => container.querySelector("main")!;
  try {
    await act(async () =>
      root.render(
        <PluginPage workspacePath="C:/gallery-fixture" onBack={onBack} onUsePrompt={onUsePrompt} />,
      ),
    );
    const railToggle = button("搜索已安装插件");
    expect(railToggle.getAttribute("aria-expanded")).toBe("false");
    await click(railToggle);
    const installedSearch = input("搜索已安装插件");
    expect(document.activeElement).toBe(installedSearch);
    await type(installedSearch, "no-match");
    expect(container.querySelector("aside")?.textContent).toContain("没有匹配的已安装插件");
    expect(main().textContent).toContain("Public fixture");
    expect(main().querySelector(".plugin-summary")?.textContent).toBe(
      "Review the Node.js workspace.",
    );
    expect(main().querySelector(".plugin-summary")?.textContent).not.toContain(publicRow.source);
    const installedActions = main().querySelector<HTMLElement>(".plugin-gallery-actions summary")!;
    await click(installedActions);
    await click(button("立即试用"));
    expect(onUsePrompt).toHaveBeenCalledExactlyOnceWith("Review this fixture", publicRow.source);
    expect(document.activeElement).toBe(installedActions);

    const gallerySearch = input("搜索插件");
    await type(gallerySearch, "internal.example/Private");
    expect(main().textContent).toContain("Personal fixture");
    expect(main().querySelector(".plugin-summary")).toBeNull();
    const personalFacts = main().querySelector<HTMLDetailsElement>("article .plugin-facts")!;
    expect(personalFacts.open).toBe(false);
    await click(personalFacts.querySelector("summary")!);
    expect(personalFacts.open).toBe(true);
    expect(personalFacts.textContent).toContain(personalRow.description);
    expect(main().textContent).not.toContain("Public fixture");
    await escape(gallerySearch);
    expect(button("公开").getAttribute("aria-pressed")).toBe("true");
    expect(main().textContent).not.toContain("Personal fixture");
    await click(button("个人"));
    expect(button("个人").getAttribute("aria-pressed")).toBe("true");
    expect(main().textContent).toContain("Personal fixture");
    await type(gallerySearch, "Public fixture");
    expect(main().textContent).toContain("Public fixture");
    expect(main().textContent).not.toContain("Personal fixture");
    expect(main().querySelector(".plugin-category")).toBeNull();
    expect(main().querySelector(".plugin-search-results")).toBeTruthy();
    expect(installedSearch.value).toBe("no-match");
    await escape(gallerySearch);
    expect(gallerySearch.value).toBe("");
    expect(button("个人").getAttribute("aria-pressed")).toBe("true");
    expect(main().textContent).not.toContain("Public fixture");

    await escape(installedSearch);
    expect(railToggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(railToggle);
    const menu = main().querySelector<HTMLDetailsElement>(".plugin-add-menu")!;
    const summary = menu.querySelector("summary")!;
    await click(summary);
    expect(menu.open).toBe(true);
    expect(button("创建插件")).toBeUndefined();
    await escape(button("添加市场"));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    expect(onBack).not.toHaveBeenCalled();
    await click(summary);
    await click(button("添加市场"));
    const source = main().querySelector<HTMLInputElement>(".marketplace-dialog input")!;
    const submit = main().querySelector<HTMLButtonElement>(".marketplace-dialog [type=submit]")!;
    expect(source).toBe(document.activeElement);
    expect(submit.disabled).toBe(true);
    await type(source, " example/market ");
    await type(main().querySelector<HTMLInputElement>("[name=refName]")!, " stable ");
    const paths = main().querySelector<HTMLTextAreaElement>("[name=sparsePaths]")!;
    await act(async () => {
      editTextarea(paths, " plugins/codex \n\n plugins/review ");
    });
    await click(submit);
    expect(main().querySelector("[role=alert]")?.textContent).toContain("添加市场失败");
    expect(main().textContent).not.toContain("private diagnostic");
    expect(source.value).toBe(" example/market ");
    await click(submit);
    expect(changeManagedResource).toHaveBeenCalledWith(
      {
        group: "market",
        action: "addMarketplace",
        source: "example/market",
        refName: "stable",
        sparsePaths: ["plugins/codex", "plugins/review"],
      },
      expect.anything(),
    );
    expect(main().querySelector(".marketplace-dialog")).toBeNull();

    await click(button("已安装"));
    expect(main().querySelector("h1")?.textContent).toBe("已安装");
    expect(main().textContent).toContain("Public fixture");
    expect(main().querySelector(".plugin-summary")?.textContent).toBe(
      "Review the Node.js workspace.",
    );
    expect(main().textContent).not.toContain("Personal fixture");
    await click(button("发现插件"));
    expect(main().querySelector("h1")?.textContent).toBe("发现插件");

    await click(button("技能"));
    expect(button("技能").getAttribute("aria-current")).toBe("page");
    expect(input("搜索技能")).toBeTruthy();
    expect(
      listManagedResources.mock.calls.filter(([request]) => request.group === "skills"),
    ).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.unstubAllGlobals();
  }
});

test.each(["pointer", "focus"] as const)(
  "only Skills %s intent warms the current workspace and activation joins the pending read",
  async (intent) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    listManagedResources.mockReset();
    publishResourceChange();
    const skills = Promise.withResolvers<{ entries: ManagedResource[]; partial: boolean }>();
    listManagedResources.mockImplementation(({ group }) =>
      group === "skills" ? skills.promise : Promise.resolve({ entries: [], partial: false }),
    );
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const button = (name: string) =>
      [...container.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;
    const signal = (target: HTMLElement) =>
      act(async () => {
        if (intent === "focus") target.focus();
        else target.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      });
    const readGroups = () => listManagedResources.mock.calls.map(([params]) => params.group);
    try {
      await act(async () =>
        root.render(<PluginPage workspacePath="C:/intent-fixture" onBack={() => {}} />),
      );
      await signal(button("已安装"));
      await signal(button("MCP 服务"));
      expect(readGroups()).toEqual(["plugins", "market"]);
      await signal(button("技能"));
      expect(container.querySelector("main h1")?.textContent).toBe("发现插件");
      expect(listManagedResources).toHaveBeenLastCalledWith(
        { group: "skills", workspacePath: "C:/intent-fixture" },
        expect.anything(),
      );
      await act(async () => button("技能").click());
      expect(readGroups()).toEqual(["plugins", "market", "skills"]);
      await act(async () => skills.resolve({ entries: [], partial: false }));
      expect(container.querySelector("main")?.textContent).toContain("当前工作区暂无技能");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);
