// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DesktopPetSettings } from "@renderer/features/settings/components/appearance/DesktopPetSettings";
import { SettingsButton } from "@renderer/features/settings/components/controls/SettingsButton";
import { Chat } from "@renderer/features/threads/components/Chat";
import {
  getDesktopPetSettings,
  setDesktopPetSettings,
  toggleDesktopPet,
} from "@renderer/services/platform/desktopPet";
import { getDesktopRpc, type DesktopPetChanged } from "@renderer/services/platform/electrobun";
import { editTextarea } from "../../../support/editTextarea";

const { postMessage } = vi.hoisted(() => {
  const postMessage = vi.fn<(packet: string) => void>();
  Object.assign(window, {
    __electrobunWebviewId: 1,
    __electrobunHostBridge: { postMessage },
    __electrobun: { receiveMessageFromHost: vi.fn() },
  });
  return { postMessage };
});

const pets = [
  { key: "one", name: "一号" },
  { key: "two", name: "二号" },
];

type RequestPacket = { id: number; method: string; params?: unknown };

function receive(packet: unknown) {
  window.__electrobun!.receiveMessageFromHost(packet);
}

function requests(method: string): RequestPacket[] {
  return postMessage.mock.calls
    .map(([packet]) => JSON.parse(packet) as RequestPacket)
    .filter((packet) => packet.method === method);
}

function reply(method: string, payload: unknown) {
  const id = requests(method).at(-1)!.id;
  receive({ type: "response", id, success: true, payload });
}

function push(changed: DesktopPetChanged) {
  receive({ type: "message", id: "desktopPetChanged", payload: changed });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  postMessage.mockReset();
  ({ container, root } = createRendererRoot());
  await getDesktopRpc();
});

afterEach(async () => {
  await removeRendererRoot(root, container);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("settings merges live selection and visibility without losing the catalog to a late reply", async () => {
  await act(async () => root.render(<DesktopPetSettings />));
  await act(async () => root.render(null));
  await act(async () => root.render(<DesktopPetSettings />));
  expect(requests("getDesktopPetSettings")).toHaveLength(1);
  await act(async () => {
    push({ selectedKey: "two", enabled: true });
    reply("getDesktopPetSettings", { pets, selectedKey: "one", enabled: false });
  });
  const selected = () =>
    container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value;
  const display = container.querySelector<HTMLInputElement>('[role="switch"]')!;
  expect(selected()).toBe("two");
  expect(display.checked).toBe(true);
  expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(2);

  await act(async () => push({ selectedKey: "one", enabled: false }));
  expect(selected()).toBe("one");
  expect(display.checked).toBe(false);
  expect(requests("getDesktopPetSettings")).toHaveLength(1);

  await act(async () => display.click());
  expect(requests("setDesktopPetSettings").at(-1)?.params).toEqual({
    selectedKey: "one",
    enabled: true,
  });
  await act(async () => {
    push({ selectedKey: "one", enabled: true });
    push({ selectedKey: "one", enabled: false }); // The overlay was then dismissed.
    reply("setDesktopPetSettings", { pets, selectedKey: "one", enabled: true });
  });
  expect(display.checked).toBe(false);
  expect(display.disabled).toBe(false);
  await act(async () => root.render(null));
  await act(async () => root.render(<DesktopPetSettings />));
  await act(async () =>
    reply("getDesktopPetSettings", { pets, selectedKey: "two", enabled: false }),
  );
  await act(async () => root.render(null));
  await act(async () => root.render(<DesktopPetSettings />));
  expect(container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value).toEqual(
    "two",
  );
  expect(requests("getDesktopPetSettings")).toHaveLength(2);
  await act(async () =>
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.getAttribute("aria-label") === "刷新宠物列表")!
      .click(),
  );
  expect(requests("getDesktopPetSettings")).toHaveLength(3);
  await act(async () =>
    reply("getDesktopPetSettings", { pets, selectedKey: "one", enabled: false }),
  );
});

test.each([true, false])(
  "settings menu applies the displayed pet command after a visibility push (visible: %s)",
  async (visible) => {
    const openSettings = vi.fn();
    await act(async () => push({ selectedKey: "one", enabled: !visible }));
    await act(async () => root.render(<SettingsButton onOpen={openSettings} />));
    const trigger = container.querySelector("button")!;
    await act(async () => trigger.click());
    await act(async () => {
      push({ selectedKey: "two", enabled: visible });
      reply("getDesktopPetSettings", { pets, selectedKey: "one", enabled: !visible });
    });
    const action = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(action.textContent).toBe(visible ? "隐藏宠物" : "显示宠物");
    await act(async () => action.click());
    expect(requests("setDesktopPetSettings").at(-1)?.params).toEqual({
      selectedKey: "two",
      enabled: !visible,
    });
    await act(async () => {
      push({ selectedKey: "two", enabled: !visible });
      reply("setDesktopPetSettings", { pets, selectedKey: "two", enabled: !visible });
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(openSettings).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "Enter submits /pet locally in a projectless chat (navigation pending: %s)",
  async (navigationPending) => {
    postMessage.mockImplementation((raw) => {
      const { id, method } = JSON.parse(raw) as RequestPacket;
      if (method === "toggleDesktopPet") return;
      receive({ type: "response", id, success: true, payload: [] });
    });
    await act(async () =>
      root.render(
        <Chat
          workspacePath="projectless"
          projectHome={navigationPending ? null : true}
          navigationPending={navigationPending}
        />,
      ),
    );
    const editor = container.querySelector("textarea")!;
    await act(async () => {
      editor.focus();
      editTextarea(editor, "/pet");
    });
    const action = container.querySelector<HTMLButtonElement>('button[aria-label="切换桌面宠物"]');
    expect(action?.disabled).toBe(false);
    await act(async () =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    );
    expect(requests("toggleDesktopPet")).toHaveLength(1);
    expect(requests("submitMessage")).toHaveLength(0);
    expect(editor.value).toBe("");
    await act(async () => reply("toggleDesktopPet", { pets, selectedKey: "one", enabled: true }));
    expect(document.querySelector(".app-notification")?.textContent).toContain("已显示桌面宠物");
  },
);

test.each([
  ["getDesktopPetSettings", () => getDesktopPetSettings(true)],
  ["setDesktopPetSettings", () => setDesktopPetSettings({ selectedKey: "one", enabled: true })],
  ["toggleDesktopPet", toggleDesktopPet],
] as const)("%s waits 20 seconds for the host after sending", async (method, request) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const settled = vi.fn();
  const result = request().then(() => settled(), settled);
  await vi.advanceTimersByTimeAsync(0);
  expect(requests(method)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(settled).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: "RPC request timed out." }),
  );
  expect(requests(method)).toHaveLength(1);
});
