// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ResourceSettings } from "@renderer/features/settings/components/extensions/ResourceSettings";
import { publishResourceChange } from "@renderer/services/composer/resourceEvents";
import type { ManagedCatalog, ManagedResource } from "@shared/resources/resourceManagement";

const rpc = vi.hoisted(() => ({ listManagedResources: vi.fn(), changeManagedResource: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: rpc }),
  isDesktop: true,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  publishResourceChange();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const entry = (title: string, extra: Partial<ManagedResource> = {}): ManagedResource => ({
  key: title,
  title,
  source: "fixture",
  description: "",
  state: "enabled",
  ...extra,
});
const catalog = (...entries: ManagedResource[]): ManagedCatalog => ({ entries, partial: false });
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
  )!;
const segment = (name: string) =>
  [...container.querySelectorAll<HTMLLabelElement>(".resource-segments label")]
    .find((label) => label.textContent === name)!
    .querySelector("input")!;
const panel = () => container.querySelector<HTMLElement>(".resource-panel")!;
const search = () => panel().querySelector<HTMLInputElement>('input[type="search"]')!;
const switches = () => [...container.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
const click = (element: HTMLElement) => act(async () => element.click());
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("keeps configuration lazy, isolates category results and preserves category-specific searches", async () => {
  const late = Promise.withResolvers<ManagedCatalog>();
  const endpoint = "https://internal.example/mcp";
  const path = "D:/private/server.exe";
  rpc.listManagedResources.mockImplementation(({ group }) =>
    group === "tools"
      ? late.promise
      : Promise.resolve(
          catalog(
            entry(endpoint, { source: path }),
            entry("http://localhost:4040/other"),
            entry("workspace-index"),
            entry("Node.js"),
            entry("Next.js"),
            entry("React.js"),
          ),
        ),
  );
  await act(async () => root.render(<ResourceSettings toolsOnly />));
  expect(rpc.listManagedResources).not.toHaveBeenCalled();
  await click(button("管理资源"));
  expect(rpc.listManagedResources.mock.calls.map(([args]) => args)).toEqual([{ group: "tools" }]);
  await type(search(), "Host");
  await click(segment("MCP 服务"));
  expect(search().value).toBe("");
  expect(panel().textContent).toContain("Workspace index");
  expect(panel().textContent).not.toContain("workspace-index");
  expect(panel().textContent).not.toContain(endpoint);
  expect(panel().textContent).not.toContain(path);
  expect(panel().textContent).not.toContain("当前 Codex 用户配置");
  expect(switches().map((toggle) => toggle.getAttribute("aria-label"))).toEqual([
    "MCP 服务 1",
    "MCP 服务 2",
    "Workspace index",
    "Node.js",
    "Next.js",
    "React.js",
  ]);
  await type(search(), path);
  expect(panel().querySelectorAll(".resource-entry")).toHaveLength(1);
  await click(button("MCP 服务 1"));
  const details = panel().querySelector(".resource-entry-detail:not([hidden])");
  expect(details?.textContent).toContain(endpoint);
  expect(details?.textContent).toContain(path);
  expect(details?.textContent).toContain("当前 Codex 用户配置");
  await type(search(), "missing");
  await act(async () => late.resolve(catalog(entry("Host fixture"))));
  expect(panel().textContent).not.toContain("Host fixture");
  expect(panel().textContent).toContain("没有匹配的资源");
  await click(segment("内置工具"));
  expect(search().value).toBe("Host");
  expect(panel().textContent).toContain("Host fixture");
  await click(segment("MCP 服务"));
  expect(search().value).toBe("missing");
  expect(rpc.listManagedResources.mock.calls.map(([args]) => args.group)).toEqual([
    "tools",
    "mcpServers",
  ]);
});

test("does not render a late skill catalog in the new workspace", async () => {
  const late = Promise.withResolvers<ManagedCatalog>();
  rpc.listManagedResources.mockImplementation(({ group, workspacePath }) => {
    if (group !== "skills") return Promise.resolve(catalog());
    return workspacePath === "old" ? late.promise : Promise.resolve(catalog(entry("new skill")));
  });
  await act(async () => root.render(<ResourceSettings workspacePath="old" />));
  await click(button("管理资源"));
  await click(segment("技能"));
  await act(async () => root.render(<ResourceSettings workspacePath="new" />));
  await click(segment("技能"));
  await act(async () => late.resolve(catalog(entry("old skill"))));
  expect(panel().textContent).toContain("New skill");
  expect(panel().textContent).not.toContain("Old skill");
  expect(rpc.listManagedResources.mock.calls.map(([args]) => args)).toEqual([
    { group: "plugins" },
    { group: "skills", workspacePath: "old" },
    { group: "skills", workspacePath: "new" },
  ]);
});

test("keeps one write pending across collapse, reopen and category changes; rereads only after reopening", async () => {
  const write = Promise.withResolvers<void>();
  const reread = Promise.withResolvers<ManagedCatalog>();
  rpc.changeManagedResource.mockReturnValue(write.promise);
  rpc.listManagedResources
    .mockResolvedValueOnce(catalog(entry("Host fixture")))
    .mockResolvedValueOnce(catalog(entry("MCP fixture")))
    .mockReturnValueOnce(reread.promise);
  await act(async () => root.render(<ResourceSettings toolsOnly />));
  await click(button("管理资源"));
  const [toggle] = switches();
  await click(toggle);
  expect(rpc.changeManagedResource).toHaveBeenCalledWith(
    { group: "tools", key: "Host fixture", action: "disable" },
    expect.anything(),
  );
  await click(button("收起资源管理"));
  expect(panel().closest("[hidden]")).not.toBeNull();
  await click(button("管理资源"));
  expect(switches()[0]).toBe(toggle);
  expect(toggle.disabled).toBe(true);
  await click(toggle);
  await click(segment("MCP 服务"));
  expect(switches()[0].disabled).toBe(true);
  await click(switches()[0]);
  await click(segment("内置工具"));
  expect(rpc.changeManagedResource).toHaveBeenCalledOnce();
  await click(button("收起资源管理"));
  await act(async () => write.resolve());
  expect(rpc.listManagedResources).toHaveBeenCalledTimes(2);
  await click(button("管理资源"));
  expect(switches()[0].disabled).toBe(true);
  await act(async () => reread.resolve(catalog(entry("Host fixture", { state: "disabled" }))));
  expect(switches()[0].checked).toBe(false);
  expect(switches()[0].disabled).toBe(false);
  expect(rpc.changeManagedResource).toHaveBeenCalledOnce();
});

test("shows partial and failed reads without allowing ambiguous, blocked or stale writes", async () => {
  rpc.listManagedResources
    .mockResolvedValueOnce({
      ...catalog(
        entry("First duplicate", { key: "shared" }),
        entry("Second duplicate", { key: "shared" }),
        entry("Blocked fixture", { availability: "blocked" }),
        entry("Writable fixture"),
      ),
      partial: true,
    })
    .mockRejectedValueOnce(new Error("private diagnostics"));
  await act(async () => root.render(<ResourceSettings toolsOnly />));
  await click(button("管理资源"));
  expect(panel().textContent).toContain("部分来源暂不可用");
  expect(switches()).toHaveLength(1);
  expect(switches()[0].disabled).toBe(false);
  await click(button("刷新目录"));
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "刷新失败",
  );
  expect(panel().textContent).not.toContain("private diagnostics");
  expect(switches()[0].disabled).toBe(true);
  await click(switches()[0]);
  expect(rpc.changeManagedResource).not.toHaveBeenCalled();
});
