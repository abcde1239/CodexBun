// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DesktopPetSettings } from "@renderer/features/settings/components/appearance/DesktopPetSettings";
import {
  getDesktopPetSettings,
  getDesktopPetPreview,
  importDesktopPet,
  setDesktopPetSettings,
  toggleDesktopPet,
} from "@renderer/services/platform/desktopPet";
import { Composer } from "@renderer/features/composer/components/Composer";

vi.mock("@renderer/services/platform/desktopPet", () => ({
  getDesktopPetSettings: vi.fn(),
  getDesktopPetPreview: vi.fn(),
  importDesktopPet: vi.fn(),
  setDesktopPetSettings: vi.fn(),
  toggleDesktopPet: vi.fn(),
}));

const pets = [
  { key: "one", name: "一号" },
  { key: "two", name: "二号", description: "合成宠物" },
];
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  vi.mocked(getDesktopPetPreview).mockResolvedValue("data:image/webp;base64,AA==");
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

test("uses host catalog keys, reflects visibility on revisit, and refreshes the installed list", async () => {
  vi.mocked(getDesktopPetSettings)
    .mockResolvedValueOnce({ pets, selectedKey: "one", enabled: true })
    .mockResolvedValueOnce({ pets, selectedKey: "two", enabled: false })
    .mockResolvedValueOnce({ pets: [], selectedKey: null, enabled: false });
  vi.mocked(setDesktopPetSettings).mockResolvedValue({ pets, selectedKey: "two", enabled: true });
  await act(async () => root.render(<DesktopPetSettings />));
  expect(container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value).toBe(
    "one",
  );
  await act(async () => container.querySelector<HTMLInputElement>('input[value="two"]')!.click());
  expect(setDesktopPetSettings).toHaveBeenCalledExactlyOnceWith({
    selectedKey: "two",
    enabled: true,
  });
  expect(container.textContent).toContain("合成宠物");
  await act(async () => root.render(null));
  await act(async () => root.render(<DesktopPetSettings />));
  const display = container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(display.checked).toBe(false);
  await act(async () => display.click());
  expect(setDesktopPetSettings).toHaveBeenLastCalledWith({ selectedKey: "two", enabled: true });
  expect(display.checked).toBe(true);
  await act(async () => container.querySelector("button")!.click());
  expect(getDesktopPetSettings).toHaveBeenCalledTimes(3);
  expect(container.querySelector<HTMLInputElement>('input[type="range"]')?.disabled).toBe(true);
  expect(container.querySelector<HTMLInputElement>('input[role="switch"]')?.disabled).toBe(true);
  expect(container.textContent).toContain("未找到已安装宠物");
});

test("selects a scale and uses the imported catalog returned by the host", async () => {
  const initial = { pets, selectedKey: "one", enabled: false };
  vi.mocked(getDesktopPetSettings).mockResolvedValue(initial);
  vi.mocked(setDesktopPetSettings).mockResolvedValue({ ...initial, scale: 150 });
  vi.mocked(importDesktopPet).mockResolvedValue({
    ...initial,
    pets: [...pets, { key: "three", name: "新宠物" }],
    selectedKey: "three",
    scale: 150,
  });
  await act(async () => root.render(<DesktopPetSettings />));
  const scale = container.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => {
    scale.value = "2";
    scale.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(scale.getAttribute("aria-valuetext")).toBe("125%");
  expect(setDesktopPetSettings).not.toHaveBeenCalled();
  await act(async () => {
    scale.value = "3";
    scale.dispatchEvent(new Event("input", { bubbles: true }));
    scale.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(setDesktopPetSettings).toHaveBeenCalledTimes(1);
  expect(setDesktopPetSettings).toHaveBeenCalledWith({
    selectedKey: "one",
    enabled: false,
    scale: 150,
  });
  await act(async () =>
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent === "导入宠物")!
      .click(),
  );
  expect(importDesktopPet).toHaveBeenCalledOnce();
  expect(container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value).toBe(
    "three",
  );
  expect(container.querySelector('input[type="range"]')?.getAttribute("aria-valuetext")).toBe(
    "150%",
  );
});

test("reports an unconfirmed update and recovers from the authoritative refresh", async () => {
  vi.mocked(getDesktopPetSettings).mockResolvedValue({ pets, selectedKey: "one", enabled: false });
  vi.mocked(setDesktopPetSettings).mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => root.render(<DesktopPetSettings />));
  const display = container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  await act(async () => display.click());
  expect(display.checked).toBe(false);
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "无法确认",
  );
  await act(async () => container.querySelector("button")!.click());
  expect(display.disabled).toBe(false);
  expect(container.querySelector("[role=alert]")).toBeNull();
});

test.each([true, false])(
  "blank composer /pet consumes the command locally (success %s)",
  async (succeeds) => {
    if (succeeds)
      vi.mocked(toggleDesktopPet).mockResolvedValue({ pets, selectedKey: "one", enabled: false });
    else vi.mocked(toggleDesktopPet).mockRejectedValue(new Error("unavailable"));
    const send = vi.fn(() => true);
    const edit = vi.fn();
    await act(async () =>
      root.render(
        <Composer
          workspacePath=""
          newChat
          draft=" /PET "
          desktopPetEnabled
          pending={false}
          disabled={false}
          stopping={false}
          onEdit={edit}
          onSend={send}
        />,
      ),
    );
    const action = container.querySelector<HTMLButtonElement>('button[aria-label="切换桌面宠物"]')!;
    expect(action.disabled).toBe(false);
    await act(async () => action.click());
    expect(toggleDesktopPet).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledExactlyOnceWith("");
    expect(send).not.toHaveBeenCalled();
    const feedback = document.querySelector(
      succeeds ? ".app-notification [role=status]" : ".app-notification [role=alert]",
    );
    expect(feedback?.textContent).toContain(succeeds ? "已隐藏桌面宠物" : "无法确认桌面宠物已切换");
  },
);

test("a late preview from the previous pet cannot replace the selected pet image", async () => {
  let finish!: (url: string) => void;
  vi.mocked(getDesktopPetSettings).mockResolvedValue({ pets, selectedKey: "one", enabled: false });
  vi.mocked(setDesktopPetSettings).mockResolvedValue({ pets, selectedKey: "two", enabled: false });
  vi.mocked(getDesktopPetPreview)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce("data:image/webp;base64,Ag==");
  await act(async () => root.render(<DesktopPetSettings />));
  await act(async () => container.querySelector<HTMLInputElement>('input[value="two"]')!.click());
  await act(async () => finish("data:image/webp;base64,AQ=="));
  expect(container.querySelector("figure img")?.getAttribute("src")).toBe(
    "data:image/webp;base64,Ag==",
  );
});
