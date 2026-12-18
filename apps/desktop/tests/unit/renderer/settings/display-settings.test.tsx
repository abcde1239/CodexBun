// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { SettingsCenter } from "@renderer/features/settings/components/SettingsCenter";
import { WorkbenchTheme } from "@renderer/features/settings/preferences/workbenchThemePreference";

const sizeKey = "codexBun.appearance.codeFontSize";
const transparencyKey = "codexBun.appearance.reduceTransparency";
let root: Root;
let container: HTMLElement;

function Fixture({ open = true }: { open?: boolean }) {
  return (
    <>
      <WorkbenchTheme />
      <SettingsCenter open={open} initialSection="appearance" onClose={() => undefined} />
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  delete document.documentElement.dataset.theme;
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function labelledSelect(title: string) {
  const select = [...container.querySelectorAll("select")].find((select) => {
    const labelId = select.getAttribute("aria-labelledby");
    return labelId && document.getElementById(labelId)?.textContent === title;
  });
  if (!select) throw new Error(`Missing select: ${title}`);
  return select;
}

function controls() {
  const size = labelledSelect("代码字号");
  const transparency = container.querySelector<HTMLInputElement>('input[role="switch"]');
  if (!transparency) throw new Error("Display preferences are missing");
  return { size, transparency };
}

async function chooseOption(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function toggle(input: HTMLInputElement) {
  await act(async () => input.click());
}

async function renderSettings() {
  await act(async () => root.render(<Fixture />));
  await act(() => vi.dynamicImportSettled());
}

async function remount() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderSettings();
}

function expectDefaultDisplay() {
  const html = document.documentElement;
  const { size, transparency } = controls();
  expect(size.value).toBe("default");
  expect(transparency.checked).toBe(false);
  expect(html.dataset.codeFontSize).toBeUndefined();
  expect(html.style.getPropertyValue("--code-font-size")).toBe("");
  expect(html.dataset.reduceTransparency).toBeUndefined();
}

test("applies and restores a persisted display choice, and resets without imposing a default size", async () => {
  const html = document.documentElement;
  await renderSettings();
  expectDefaultDisplay();
  const { size, transparency } = controls();
  await chooseOption(size, "16");
  await toggle(transparency);
  expect(html.dataset.codeFontSize).toBe("16");
  expect(html.style.getPropertyValue("--code-font-size")).toBe("16px");
  expect(html.dataset.reduceTransparency).toBe("true");
  expect(localStorage.getItem(sizeKey)).toBe("16");
  expect(localStorage.getItem(transparencyKey)).toBe("on");

  await remount();
  const restored = controls();
  expect(restored.size.value).toBe("16");
  expect(restored.transparency.checked).toBe(true);
  expect(html.style.getPropertyValue("--code-font-size")).toBe("16px");
  expect(html.dataset.reduceTransparency).toBe("true");
  await chooseOption(restored.size, "default");
  await toggle(restored.transparency);
  expectDefaultDisplay();
  await remount();
  expectDefaultDisplay();
});

test("ignores out-of-range or unrecognized stored preferences", async () => {
  localStorage.setItem(sizeKey, "160");
  localStorage.setItem(transparencyKey, "unknown");
  await renderSettings();
  expectDefaultDisplay();
});

test("falls back from the retired preset without changing dark mode", async () => {
  const key = "codexBun.appearance.workbenchTheme";
  const { dataset } = document.documentElement;
  localStorage.setItem("codexBun.appearance", "dark");
  localStorage.setItem(key, "indigo");
  await renderSettings();
  expect(labelledSelect("工作台主题").value).toBe("default");
  expect(dataset.workbenchTheme).toBeUndefined();

  expect(labelledSelect("工作台主题").options).toHaveLength(1);
  expect(dataset.theme).toBe("dark");

  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<Fixture open={false} />));
  expect(container.childElementCount).toBe(0);
  expect(dataset.workbenchTheme).toBeUndefined();
  await renderSettings();
  expect(labelledSelect("工作台主题").value).toBe("default");
  expect(dataset.theme).toBe("dark");
});

test("reads peer-window display changes without remounting controls", async () => {
  await renderSettings();
  const { size, transparency } = controls();
  await act(async () => {
    for (const [key, value] of [
      [sizeKey, "14"],
      [transparencyKey, "on"],
    ]) {
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
    }
  });
  expect(controls().size).toBe(size);
  expect(size.value).toBe("14");
  expect(transparency.checked).toBe(true);
  expect(document.documentElement.style.getPropertyValue("--code-font-size")).toBe("14px");
  expect(document.documentElement.dataset.reduceTransparency).toBe("true");
});

test("restores only the main conversation size even when Settings starts closed", async () => {
  const key = "codexBun.appearance.conversationBodySize";
  const html = document.documentElement;
  const token = () => html.style.getPropertyValue("--conversation-body-size");
  localStorage.setItem(key, "99");
  await renderSettings();
  const body = labelledSelect("对话正文字号");
  expect(body.value).toBe("default");
  expect(body.labels?.length).toBe(1);
  expect(document.getElementById(body.getAttribute("aria-describedby")!)?.textContent).toContain(
    "主聊天",
  );
  expect(html.dataset.conversationBodySize).toBeUndefined();
  expect(token()).toBe("");
  expect([...body.options].map((option) => option.value)).toEqual([
    "default",
    "12",
    "13",
    "14",
    "15",
    "16",
    "18",
    "20",
  ]);

  await chooseOption(controls().size, "11");
  for (const value of ["12", "20"]) {
    await chooseOption(body, value);
    expect(localStorage.getItem(key)).toBe(value);
    expect(html.dataset.conversationBodySize).toBe(value);
    expect(token()).toBe(`${value}px`);
    expect(html.style.getPropertyValue("--code-font-size")).toBe("11px");
  }
  await act(async () => root.unmount());
  expect(token()).toBe("");
  root = createRoot(container);
  await act(async () => root.render(<Fixture open={false} />));
  expect(container.childElementCount).toBe(0);
  expect(token()).toBe("20px");
  await renderSettings();
  const restored = labelledSelect("对话正文字号");
  expect(restored.value).toBe("20");
  await chooseOption(restored, "default");
  await remount();
  expect(labelledSelect("对话正文字号").value).toBe("default");
  expect(html.dataset.conversationBodySize).toBeUndefined();
  expect(token()).toBe("");
  expect(controls().size.value).toBe("11");
});

test("motion follows system changes unless overridden, including while settings are closed", async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query.includes("reduced-motion") ? media : Object.assign(new EventTarget(), { matches: false }),
  );
  const { dataset } = document.documentElement;
  await renderSettings();
  const motion = labelledSelect("界面动效");
  expect(motion.value).toBe("system");
  expect(dataset.motion).toBe("off");
  media.matches = true;
  await act(async () => {
    media.dispatchEvent(new Event("change"));
  });
  expect(dataset.motion).toBe("on");
  await chooseOption(motion, "off");
  expect(dataset.motion).toBe("off");
  await remount();
  expect(labelledSelect("界面动效").value).toBe("off");
  media.matches = false;
  await chooseOption(labelledSelect("界面动效"), "on");
  await act(async () => {
    media.dispatchEvent(new Event("change"));
  });
  expect(dataset.motion).toBe("on");
  await chooseOption(labelledSelect("界面动效"), "system");
  await act(async () => root.render(<Fixture open={false} />));
  expect(dataset.motion).toBe("off");
  media.matches = true;
  await act(async () => {
    media.dispatchEvent(new Event("change"));
  });
  expect(dataset.motion).toBe("on");
});
