// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DefaultEnvironmentSettings } from "@renderer/features/settings/components/projects/DefaultEnvironmentSettings";
import type { EnvironmentDefaults } from "@shared/settings/programming";

const { read, save } = vi.hoisted(() => ({
  read: vi.fn<() => Promise<EnvironmentDefaults>>(),
  save: vi.fn<(params: { config: EnvironmentDefaults }) => Promise<EnvironmentDefaults>>(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({
    request: { getDefaultEnvironment: read, saveDefaultEnvironment: save },
  }),
}));
const initial: EnvironmentDefaults = { revision: "first", shell: "powershell", editor: "code" };
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  localStorage.removeItem("codexBun.browser.file");
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const mount = () => act(async () => root.render(<DefaultEnvironmentSettings />));
function field(label: string) {
  return [...host.querySelectorAll("select")].find(
    (s) => document.getElementById(s.getAttribute("aria-labelledby")!)?.textContent === label,
  )!;
}
async function choose(label: string, value: string) {
  await act(async () => {
    const select = field(label);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const refresh = () => act(async () => host.querySelector("button")!.click());

test("saves each change against the last host receipt and disables controls while saving", async () => {
  read.mockResolvedValue(initial);
  const pending = Promise.withResolvers<EnvironmentDefaults>();
  save.mockReturnValueOnce(pending.promise);
  await mount();
  expect(save).not.toHaveBeenCalled();
  expect(field("项目文件链接").value).toBe("preview");
  await choose("项目文件链接", "editor");
  expect(localStorage.getItem("codexBun.browser.file")).toBe("editor");
  expect(save).not.toHaveBeenCalled();
  await choose("默认文件打开位置", "system");
  expect(save).toHaveBeenCalledWith({ config: { ...initial, editor: "system" } });
  expect(field("集成终端 Shell").disabled).toBe(true);
  const receipt: EnvironmentDefaults = { ...initial, revision: "second", editor: "system" };
  await act(async () => pending.resolve(receipt));
  expect(field("默认文件打开位置").value).toBe("system");
  save.mockResolvedValue({ ...receipt, shell: "wsl", revision: "third" });
  await choose("集成终端 Shell", "wsl");
  expect(save).toHaveBeenLastCalledWith({ config: { ...receipt, shell: "wsl" } });
  expect(field("集成终端 Shell").value).toBe("wsl");
});

test("failed read and stale save require a fresh host value before editing again", async () => {
  read
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce({ ...initial, shell: "bash", revision: "peer" });
  await mount();
  expect(field("默认文件打开位置")).toBeUndefined();
  expect(field("项目文件链接").disabled).toBe(false);
  await refresh();
  save.mockRejectedValueOnce(Error("stale"));
  await choose("集成终端 Shell", "cmd");
  expect(
    [...document.querySelectorAll('.app-notification [role="alert"]')]
      .map((item) => item.textContent)
      .join(),
  ).toContain("未能保存");
  expect(field("集成终端 Shell")).toBeUndefined();
  await refresh();
  expect(field("集成终端 Shell").value).toBe("bash");
  expect(save).toHaveBeenCalledTimes(1);
});
