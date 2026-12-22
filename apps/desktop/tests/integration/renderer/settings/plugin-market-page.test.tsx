// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { ManagedResource, ResourceChange } from "@shared/resources/resourceManagement";
import { PluginPage } from "@renderer/features/settings/components/extensions/PluginPage";
import type { PluginPageHandle } from "@renderer/features/settings/state/pluginNavigation";
import {
  publishResourceChange,
  resourceRevision,
} from "@renderer/services/composer/resourceEvents";

const rpc = vi.hoisted(() => ({
  listManagedResources: vi.fn(),
  changeManagedResource: vi.fn(),
  browseManagedPlugin: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: rpc }),
  isDesktop: true,
}));

beforeEach(() => {
  vi.resetAllMocks();
  publishResourceChange();
});

test("catalog actions update the installed sidebar, chat resource revision and available controls after rereading the host", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const row: ManagedResource = {
    source: "sample@demo",
    key: "demo-row",
    category: "Productivity",
    title: "示例",
    description: "插件描述",
    installed: false,
    state: "available",
  };
  rpc.listManagedResources.mockImplementation(async ({ group }) => ({
    entries: group === "plugins" && !row.installed ? [] : [{ ...row }],
    partial: group === "market",
  }));
  rpc.changeManagedResource.mockImplementation(async (change: ResourceChange) => {
    switch (change.action) {
      case "install":
        row.installed = true;
        row.canUpdate = true;
        row.state = "enabled";
        break;
      case "disable":
        row.state = "disabled";
        break;
      case "enable":
        row.state = "enabled";
        break;
      case "uninstall":
        row.installed = false;
        row.state = "available";
        break;
    }
  });
  const start = resourceRevision();
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
    )!;
  const click = (el: HTMLElement) => act(async () => el.click());
  try {
    await act(async () => root.render(<PluginPage onBack={() => {}} />));
    expect(container.querySelector("aside")?.textContent).toContain("暂无已安装插件");
    expect(container.textContent).toContain("部分市场来源暂不可用");
    await click(button("安装 示例"));
    expect(container.querySelector("aside")?.textContent).toContain("示例");
    await click(button("已安装"));
    for (const name of ["更新", "停用", "启用", "卸载"]) {
      await click(container.querySelector(".plugin-card-action summary")!);
      await click(button(name));
      if (name === "停用")
        expect(container.querySelector("article")?.textContent).toContain("已停用");
    }
    expect(container.querySelector("article")).toBeNull();
    expect(resourceRevision() - start).toBe(5);
    await click(button("发现插件"));
    expect(button("安装 示例")).toBeTruthy();
    rpc.changeManagedResource.mockRejectedValueOnce(new Error("private diagnostic"));
    await click(button("安装 示例"));
    expect(container.textContent).toContain("安装失败");
    expect(container.textContent).not.toContain("private diagnostic");
    expect(button("安装 示例").disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("plugin skill click hands the verified document and exact identity to the file sidebar", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const id = "a".repeat(64);
  const row: ManagedResource = {
    source: "sample@demo",
    key: "demo-row",
    title: "Sample",
    description: "",
    state: "enabled",
    installed: true,
    canBrowse: true,
  };
  const documentResult = { kind: "skill" as const, name: "Outline", markdown: "# Offline sample" };
  rpc.listManagedResources.mockResolvedValue({ entries: [row], partial: false });
  rpc.browseManagedPlugin.mockImplementation(async ({ skill }) =>
    skill
      ? documentResult
      : {
          kind: "plugin",
          name: "Sample",
          description: "",
          skills: [{ id, name: "Outline", description: "" }],
        },
  );
  const openFile = vi.fn(() => true);
  try {
    await act(async () =>
      root.render(
        <PluginPage
          initialPluginId={row.source}
          workspacePath="C:/fixture"
          onBack={() => {}}
          onOpenSkill={openFile}
        />,
      ),
    );
    const skill = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Outline",
    );
    expect(skill).toBeDefined();
    await act(async () => skill!.click());
    expect(rpc.browseManagedPlugin).toHaveBeenLastCalledWith(
      { group: "plugins", key: row.key, skill: id },
      expect.anything(),
    );
    expect(openFile).toHaveBeenCalledExactlyOnceWith(documentResult, id, skill);
    expect(container.querySelector("dialog")).toBeNull();
    rpc.changeManagedResource.mockImplementationOnce(async () => {
      row.state = "disabled";
    });
    await act(async () =>
      container.querySelector<HTMLElement>(".plugin-detail-header summary")!.click(),
    );
    const disable = [...container.querySelectorAll(".plugin-detail-header button")].find(
      (button) => button.textContent === "停用",
    ) as HTMLButtonElement;
    await act(async () => disable.click());
    expect(rpc.changeManagedResource).toHaveBeenLastCalledWith(
      { group: "plugins", key: row.key, action: "disable" },
      expect.anything(),
    );
    expect(container.querySelector(".plugin-detail-header button")?.textContent).toBe("启用");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("warm gallery and detail re-entry paint before their revalidations and share requests", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const row: ManagedResource = {
    source: "performance@demo",
    key: "performance",
    title: "Warm fixture",
    description: "Loaded description",
    state: "enabled",
    installed: true,
    canBrowse: true,
  };
  const catalog = { entries: [row], partial: false };
  const detail = { kind: "plugin", name: "Warm fixture", description: "Loaded detail", skills: [] };
  const slowMarket = Promise.withResolvers<typeof catalog>();
  const slowDetail = Promise.withResolvers<typeof detail>();
  let delayed = false;
  let marketCount = 0;
  let detailCount = 0;
  rpc.listManagedResources.mockImplementation(async ({ group }) => {
    if (group !== "market") return catalog;
    marketCount++;
    return delayed ? slowMarket.promise : catalog;
  });
  rpc.browseManagedPlugin.mockImplementation(async () => {
    detailCount++;
    return delayed ? slowDetail.promise : detail;
  });
  const page = (initialPluginId?: string) => (
    <PluginPage
      key={initialPluginId ?? "gallery"}
      initialPluginId={initialPluginId}
      workspacePath="C:/perf-fixture"
      onBack={() => {}}
    />
  );
  try {
    await act(async () => root.render(page()));
    await act(async () => root.render(page(row.source)));
    now = 60_001;
    delayed = true;
    await act(async () => root.render(page()));
    const galleryBeforeNetwork = container.textContent?.includes("Loaded description");
    await act(async () => root.render(page(row.source)));
    const detailBeforeNetwork = container.textContent?.includes("Loaded detail");
    await act(async () => root.render(page()));
    await act(async () => root.render(page(row.source)));
    if (process.env.CODEXBUN_PLUGIN_PERF === "1")
      console.info({ galleryBeforeNetwork, detailBeforeNetwork, marketCount, detailCount });
    expect({ galleryBeforeNetwork, detailBeforeNetwork, marketCount, detailCount }).toEqual({
      galleryBeforeNetwork: true,
      detailBeforeNetwork: true,
      marketCount: 2,
      detailCount: 2,
    });
  } finally {
    slowMarket.resolve(catalog);
    slowDetail.resolve(detail);
    await act(async () => root.unmount());
    clock.mockRestore();
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("cold failures can retry and an older directory cannot return after policy invalidation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const row: ManagedResource = {
    title: "Previously allowed fixture",
    key: "allowed",
    source: "allowed@fixture",
    description: "",
    state: "available",
  };
  const empty = { entries: [], partial: false };
  const first = Promise.withResolvers<typeof empty>();
  const retry = Promise.withResolvers<{ entries: ManagedResource[]; partial: boolean }>();
  let requests = 0;
  rpc.listManagedResources.mockImplementation(async ({ group }) => {
    if (group !== "market") return empty;
    requests++;
    return requests === 1 ? first.promise : requests === 2 ? retry.promise : empty;
  });
  try {
    await act(async () => root.render(<PluginPage onBack={() => {}} />));
    expect(container.querySelector(".plugin-gallery-skeleton > div:nth-child(6)")).toBeTruthy();
    expect(container.textContent).not.toContain("目录中暂无条目");
    await act(async () => first.reject(Error("private diagnostic")));
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "无法读取目录",
    );
    expect(container.textContent).not.toContain("private diagnostic");
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".plugin-read-error button")!.click(),
    );
    expect(container.querySelector(".plugin-gallery-skeleton")).toBeTruthy();
    await act(async () => publishResourceChange());
    expect(container.textContent).toContain("目录中暂无条目");
    await act(async () => retry.resolve({ entries: [row], partial: false }));
    expect(container.textContent).not.toContain(row.title);
    await act(async () => root.render(<PluginPage key="remount" onBack={() => {}} />));
    expect(container.textContent).toContain("目录中暂无条目");
    expect(requests).toBe(3);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("gallery Back restores the query, scroll and opener without changing installed search", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const navigation = createRef<PluginPageHandle>();
  const forward = vi.fn();
  const row: ManagedResource = {
    title: "Design tool",
    key: "design",
    source: "design@fixture",
    description: "",
    canBrowse: true,
    state: "available",
  };
  const installed: ManagedResource = {
    ...row,
    title: "Installed tool",
    source: "installed@fixture",
    key: "installed",
    installed: true,
    state: "enabled",
  };
  rpc.listManagedResources.mockImplementation(async ({ group }) => ({
    entries: group === "plugins" ? [installed] : [row],
    partial: false,
  }));
  rpc.browseManagedPlugin.mockResolvedValue({ kind: "plugin", description: "Detail", skills: [] });
  const search = (label: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const type = (label: string, value: string) =>
    act(async () => {
      const input = search(label);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const click = (selector: string) =>
    act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () =>
      root.render(
        <PluginPage ref={navigation} onBack={() => {}} onForwardAvailabilityChange={forward} />,
      ),
    );
    await click('button[aria-label="搜索已安装插件"]');
    await type("搜索已安装插件", "missing");
    expect(container.querySelector("aside")?.textContent).toContain("没有匹配的已安装插件");
    await type("搜索插件", "missing too");
    expect(container.querySelector("main")?.textContent).toContain("没有匹配的结果");
    await click('button[aria-label="清除搜索"]');
    expect(search("搜索插件").value).toBe("");
    await type("搜索插件", "design");
    container.querySelector("main")!.scrollTop = 85;
    await click(".plugin-card-link");
    expect(container.textContent).toContain("Detail");
    await click(".plugin-detail-back");
    expect(search("搜索插件").value).toBe("design");
    expect(search("搜索已安装插件").value).toBe("missing");
    expect(container.querySelector("main")!.scrollTop).toBe(85);
    expect(document.activeElement).toBe(container.querySelector(".plugin-card-link"));
    // The breadcrumb adds a gallery visit. Back now returns to its detail origin.
    await act(async () => expect(navigation.current?.goBack()).toBe(true));
    expect(container.querySelector("h1")?.textContent).toBe(row.title);
    await act(async () => expect(navigation.current?.goForward()).toBe(true));
    expect(search("搜索插件").value).toBe("design");
    await click(".plugin-card-link");
    await act(async () => expect(navigation.current?.goBack()).toBe(true));
    expect(search("搜索插件").value).toBe("design");
    expect(container.querySelector("main")!.scrollTop).toBe(85);
    expect(document.activeElement).toBe(container.querySelector(".plugin-card-link"));
    expect(forward).toHaveBeenLastCalledWith(true);
    await type("搜索插件", "tool");
    container.querySelector("main")!.scrollTop = 99;
    // Editing the query branches history, so the former forward detail is discarded.
    await act(async () => expect(navigation.current?.goForward()).toBe(false));
    await click(".plugin-card-link");
    expect(container.querySelector("h1")?.textContent).toBe(row.title);
    expect(forward).toHaveBeenLastCalledWith(false);
    await act(async () => expect(navigation.current?.goBack()).toBe(true));
    expect(search("搜索插件").value).toBe("tool");
    expect(container.querySelector("main")!.scrollTop).toBe(99);
    const initialNavigation = navigation.current?.snapshotNavigation();
    await act(async () =>
      root.render(
        <PluginPage
          key="return"
          initialNavigation={initialNavigation}
          ref={navigation}
          onBack={() => {}}
        />,
      ),
    );
    expect(search("搜索插件").value).toBe("tool");
    expect(search("搜索已安装插件").value).toBe("missing");
    expect(container.querySelector("main")!.scrollTop).toBe(99);
    await act(async () => expect(navigation.current?.goForward()).toBe(true));
    expect(container.querySelector("h1")?.textContent).toBe(row.title);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test("a late uninstall refreshes the catalog while preserving another plugin detail", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const a: ManagedResource = {
    title: "Plugin A",
    key: "a",
    source: "a@fixture",
    description: "",
    canBrowse: true,
    installed: true,
    state: "enabled",
  };
  const b = { ...a, title: "Plugin B", key: "b", source: "b@fixture" };
  const write = Promise.withResolvers<void>();
  let entries = [a, b];
  rpc.listManagedResources.mockImplementation(async () => ({ entries, partial: false }));
  rpc.browseManagedPlugin.mockResolvedValue({ kind: "plugin", description: "Detail", skills: [] });
  rpc.changeManagedResource.mockReturnValueOnce(write.promise);
  const click = (el: HTMLElement) => act(async () => el.click());
  const textButton = (text: string) =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === text,
    )!;
  try {
    await act(async () => root.render(<PluginPage onBack={() => {}} />));
    const plugin = (name: string) =>
      [...container.querySelectorAll<HTMLButtonElement>("aside button")].find(
        (button) => button.textContent?.trim() === name,
      )!;
    await click(plugin(a.title));
    expect(container.querySelector("h1")?.textContent).toBe(a.title);
    await click(container.querySelector(`summary[aria-label="管理 ${a.title}"]`)!);
    await click(textButton("卸载"));
    expect(rpc.changeManagedResource).toHaveBeenLastCalledWith(
      { group: "plugins", key: a.key, action: "uninstall" },
      expect.anything(),
    );
    await click(plugin(b.title));
    expect(container.querySelector("h1")?.textContent).toBe(b.title);
    entries = [b];
    await act(async () => write.resolve());
    expect(plugin(a.title)).toBeUndefined();
    expect(container.querySelector("h1")?.textContent).toBe(b.title);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
