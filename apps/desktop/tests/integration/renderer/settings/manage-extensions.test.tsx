// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { ManageExtensions } from "@renderer/features/settings/components/extensions/ManageExtensions";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import type { ManagedCatalog, ManagedResource } from "@shared/resources/resourceManagement";

const { listManagedResources, changeManagedResource } = vi.hoisted(() => ({
  listManagedResources: vi.fn(),
  changeManagedResource: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: { listManagedResources, changeManagedResource } }),
  isDesktop: true,
}));

test("uses host counts, contextual search, keyboard tabs and validated resource writes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onBrowseDirectory = vi.fn();
  const onOpenPlugin = vi.fn();
  const row: ManagedResource = {
    key: "opaque",
    title: "Canvas",
    description: "Design documents",
    source: "canvas@fixture",
    state: "enabled",
    installed: true,
    canBrowse: true,
  };
  const uninstalled = { ...row, key: "not-installed", installed: false, title: "Uninstalled" };
  const sources = [
    {
      key: "source",
      title: "Configured fixture",
      source: "owner/empty",
      pluginCount: 0,
      canUpdate: true,
      canRemove: true,
    },
    { key: "other", title: "Managed fixture", source: "managed", pluginCount: 2 },
  ];
  let enabled = true;
  let failSkills = true;
  listManagedResources.mockImplementation(async ({ group }) => {
    if (group === "skills" && failSkills) throw new Error("Unavailable");
    return {
      partial: false,
      entries:
        group === "plugins"
          ? [{ ...row, state: enabled ? "enabled" : "disabled" }, uninstalled]
          : group === "marketplaces"
            ? sources
            : [],
    };
  });
  changeManagedResource
    .mockImplementationOnce(async () => {
      throw new Error("Write rejected");
    })
    .mockImplementation(async () => {
      enabled = false;
    });
  const click = (element: HTMLElement) => act(async () => element.click());
  listManagedResources.mockClear();
  changeManagedResource.mockClear();
  publishResourceChange();

  try {
    await act(async () =>
      root.render(
        <ManageExtensions
          workspacePath="C:/fixture"
          onBrowseDirectory={onBrowseDirectory}
          onOpenPlugin={onOpenPlugin}
        />,
      ),
    );
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const panel = container.querySelector('[role="tabpanel"]')!;
    const toggle = () => container.querySelector<HTMLInputElement>('[role="switch"]')!;
    for (let turn = 0; turn < 4 && listManagedResources.mock.calls.length < 4; turn++) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    }
    expect(tabs.map((tab) => tab.textContent)).toEqual(["插件1", "MCP0", "技能", "市场2"]);
    expect(panel.textContent).not.toContain("Uninstalled");
    expect(listManagedResources.mock.calls.map(([input]) => input)).toEqual([
      { group: "plugins" },
      { group: "mcpServers" },
      { group: "skills", workspacePath: "C:/fixture" },
      { group: "marketplaces" },
    ]);
    await click(container.querySelector<HTMLButtonElement>('[aria-label="查看 Canvas 详情"]')!);
    expect(onOpenPlugin).toHaveBeenCalledWith(row.source, row.key);
    await click(toggle());
    expect(toggle().checked).toBe(true);
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "更改未完成",
    );
    await click(toggle());
    expect(changeManagedResource).toHaveBeenLastCalledWith(
      { group: "plugins", key: "opaque", action: "disable" },
      { maxRequestTime: 310_000 },
    );
    expect(toggle().checked).toBe(false);

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "missing",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(panel.textContent).toContain("没有匹配的结果");
    expect(tabs[0].textContent).toBe("插件1");
    await act(async () => {
      tabs[0].focus();
      tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement).toBe(tabs[3]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    await click(tabs[3]);
    expect(search.getAttribute("aria-label")).toBe("搜索市场");
    expect(search.value).toBe("");
    expect(panel.textContent).toContain("Configured fixture");
    expect(panel.textContent).toContain("0 个插件");
    expect(panel.querySelectorAll("button")).toHaveLength(2);
    await click(panel.querySelector<HTMLButtonElement>('[aria-label="升级 Configured fixture"]')!);
    expect(changeManagedResource).toHaveBeenLastCalledWith(
      { group: "marketplaces", key: "source", action: "update" },
      { maxRequestTime: 310_000 },
    );
    await click(tabs[2]);
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "无法读取目录",
    );
    failSkills = false;
    await click(panel.querySelector("button")!);
    expect(tabs[2].textContent).toBe("技能0");
    expect(panel.textContent).toContain("此目录为空");
    await click(tabs[0]);
    expect(search.value).toBe("missing");
    await click(container.querySelector("header button")!);
    expect(onBrowseDirectory).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("disables an open remove confirmation across invalidation and capability loss", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const original: ManagedResource = {
    key: "source",
    title: "Fixture",
    source: "fixture/source",
    description: "",
    state: "enabled",
    canRemove: true,
  };
  const refresh = Promise.withResolvers<ManagedCatalog>();
  let changed = false;
  listManagedResources.mockReset().mockImplementation(async ({ group }) => {
    if (group === "marketplaces" && changed) return refresh.promise;
    return { entries: group === "marketplaces" ? [original] : [], partial: false };
  });
  changeManagedResource.mockReset();
  publishResourceChange();
  try {
    await act(async () => root.render(<ManageExtensions onBrowseDirectory={() => {}} />));
    await act(async () => container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[3].click());
    const dialog = container.querySelector<HTMLDialogElement>(".manage-extensions-confirm")!;
    Object.assign(dialog, {
      showModal: () => {
        dialog.open = true;
      },
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="移除 Fixture"]')!.click(),
    );
    const confirm = dialog.querySelectorAll("button")[1];
    expect(confirm.disabled).toBe(false);
    changed = true;
    await act(async () => publishResourceChange());
    expect(confirm.disabled).toBe(true);
    await act(async () => confirm.click());
    expect(changeManagedResource).not.toHaveBeenCalled();
    await act(async () =>
      refresh.resolve({ entries: [{ ...original, canRemove: undefined }], partial: false }),
    );
    expect(confirm.disabled).toBe(true);
    expect(container.querySelector('[aria-label="移除 Fixture"]')).toBeNull();
    await act(async () => confirm.click());
    expect(changeManagedResource).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("prioritizes the selected tab and retains only same-scope display across a revision", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onOpenPlugin = vi.fn();
  const cold = Promise.withResolvers<ManagedCatalog>();
  const reread = Promise.withResolvers<ManagedCatalog>();
  const previous = Promise.withResolvers<ManagedCatalog>();
  const row: ManagedResource = {
    key: "installed",
    title: "Example",
    source: "example@fixture",
    description: "",
    state: "enabled",
    canBrowse: true,
    installed: true,
  };
  const catalog = (entries: ManagedResource[] = []) => ({ entries, partial: false });
  let refresh = false;
  const write = Promise.withResolvers<void>();
  listManagedResources.mockReset().mockImplementation(({ group, workspacePath }) => {
    if (group === "plugins") return refresh ? reread.promise : cold.promise;
    if (group === "skills" && workspacePath === "A") {
      return refresh ? previous.promise : Promise.resolve(catalog([{ ...row, title: "Skill A" }]));
    }
    return Promise.resolve(
      group === "skills" ? catalog([{ ...row, title: "Skill B" }]) : catalog(),
    );
  });
  changeManagedResource.mockReset().mockReturnValue(write.promise);
  publishResourceChange();
  const render = (workspacePath: string) =>
    act(async () =>
      root.render(
        <ManageExtensions
          workspacePath={workspacePath}
          onBrowseDirectory={() => {}}
          onOpenPlugin={onOpenPlugin}
        />,
      ),
    );
  const select = (index: number) =>
    act(async () => container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index].click());
  try {
    await render("A");
    expect(listManagedResources.mock.calls.map(([request]) => request.group)).toEqual(["plugins"]);
    expect(
      container.querySelector('[aria-label="正在读取目录"] [data-scene="extension-list"]'),
    ).toBeTruthy();
    await select(2);
    expect(listManagedResources.mock.calls[1][0]).toEqual({ group: "skills", workspacePath: "A" });
    expect(container.textContent).toContain("Skill A");
    await select(0);
    await act(async () => cold.resolve(catalog([row])));
    const toggle = container.querySelector<HTMLInputElement>('[role="switch"]')!;
    const detail = container.querySelector<HTMLButtonElement>('[aria-label="查看 Example 详情"]')!;
    await act(async () => toggle.focus());
    await act(async () => toggle.click());
    expect(toggle.checked).toBe(true);
    expect(toggle.closest("li")?.dataset.saving).toBe("true");
    expect(changeManagedResource).toHaveBeenCalledTimes(1);
    refresh = true;
    await act(async () => write.resolve());
    expect(container.querySelector('[role="switch"]')).toBe(toggle);
    expect(container.querySelector('[role="tab"]')?.textContent).toBe("插件1");
    expect(document.activeElement).toBe(toggle);
    expect(toggle.checked).toBe(false);
    expect(toggle.getAttribute("aria-disabled")).toBe("false");
    expect(container.querySelector(".manage-extensions-refresh .loading-indicator")).toBeTruthy();
    await act(async () => publishResourceChange());
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      detail.click();
      toggle.click();
    });
    expect(onOpenPlugin).not.toHaveBeenCalled();
    expect(changeManagedResource).toHaveBeenCalledTimes(1);
    await select(2);
    expect(container.textContent).toContain("Skill A");
    await render("B");
    expect(container.textContent).toContain("Skill B");
    expect(container.textContent).not.toContain("Skill A");
    await act(async () => previous.resolve(catalog([{ ...row, title: "Obsolete" }])));
    expect(container.textContent).not.toContain("Obsolete");
    await act(async () => reread.resolve(catalog([{ ...row, state: "disabled" }])));
    await select(0);
    expect(container.querySelector<HTMLInputElement>('[role="switch"]')?.checked).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
