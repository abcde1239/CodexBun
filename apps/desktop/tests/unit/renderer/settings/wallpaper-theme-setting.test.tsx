// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import {
  defaultWallpaperTheme,
  type StoredWallpaperTheme,
  type WallpaperThemeDraft,
} from "@shared/app/workbenchTheme";
import { WorkbenchThemeSetting } from "@renderer/features/settings/components/appearance/WorkbenchThemeSetting";
import { WorkbenchTheme } from "@renderer/features/settings/preferences/workbenchThemePreference";

const mocks = vi.hoisted(() => ({
  list: vi.fn(() => Promise.resolve([])),
  read: vi.fn(),
  thumbnail: vi.fn(async () => ({ settings: defaultWallpaperTheme })),
  pick: vi.fn(),
  save: vi.fn(),
  import: vi.fn(),
  remove: vi.fn(),
  export: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({ isDesktop: true }));
vi.mock("@renderer/services/platform/wallpaperThemes", () => ({ wallpaperThemes: mocks }));

function buttonNamed(node: HTMLElement, label: string) {
  return [...node.querySelectorAll("button")].find((button) => {
    const title = button.getAttribute("aria-labelledby");
    const name = title ? document.getElementById(title)?.textContent : button.textContent;
    return name === label;
  });
}

async function click(node: HTMLElement, name: string) {
  const button = buttonNamed(node, name);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}

test("previews a wallpaper independently, saves it, and restores it with the editor closed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const objectUrl = "blob:test-wallpaper";
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => objectUrl),
      revokeObjectURL,
    }),
  );
  const node = document.body.appendChild(document.createElement("div"));
  const controls = createRoot(node);
  const id = "e3998717-9032-4729-8999-772a472c7d9c";
  const image = "data:image/png;base64,cGljdHVyZQ==";
  const saved: StoredWallpaperTheme = { id, settings: defaultWallpaperTheme, image };
  mocks.pick.mockResolvedValue(image);
  mocks.save.mockImplementation((draft: WallpaperThemeDraft) => Promise.resolve({ ...draft, id }));
  mocks.read.mockResolvedValue(saved);
  mocks.import.mockRejectedValue(new Error("主题包不兼容"));

  try {
    await act(async () =>
      controls.render(
        <>
          <WorkbenchTheme />
          <WorkbenchThemeSetting />
        </>,
      ),
    );
    await click(node, "新建主题");
    const preview = node.querySelector<HTMLElement>(".wallpaper-preview");
    const projectListOpacity = [...node.querySelectorAll<HTMLLabelElement>("label")]
      .find((label) => label.querySelector("strong")?.textContent === "项目列表面板底色不透明度")!
      .querySelector<HTMLInputElement>("input")!;
    expect(projectListOpacity.disabled).toBe(false);
    expect(preview?.dataset.picture).toBeUndefined();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        projectListOpacity,
        "34",
      );
      projectListOpacity.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(preview?.style.getPropertyValue("--theme-project-list-opacity")).toBe("34%");
    expect(preview?.style.getPropertyValue("--theme-list-row-opacity")).toBe("100%");
    await click(node, "选择壁纸");
    expect(preview?.dataset.picture).toBe("home");
    expect(preview?.style.getPropertyValue("--theme-wallpaper")).toContain(objectUrl);
    expect(node.querySelector('option[value="paper-blue"]')).toBeNull();
    expect(preview?.dataset.themePalette).toBe("system");
    async function enterHex(value: string) {
      const input = node.querySelector<HTMLInputElement>('input[aria-label="HEX 色号"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await enterHex("#476d94");
    expect(preview?.dataset.previewMode).toBe("light");
    await click(node, "深色");
    expect(preview?.dataset.previewMode).toBe("dark");
    await enterHex("#a333ff");
    await click(node, "重置此颜色");
    expect(node.querySelector(".workbench-theme-editor style")?.textContent).toContain(
      "--accent:#476d94",
    );
    expect(node.querySelector(".workbench-theme-editor style")?.textContent).not.toContain(
      "#a333ff",
    );
    await enterHex("#342638");
    expect(node.querySelector(".workbench-theme-editor style")?.textContent).toContain(
      "--accent:#342638",
    );
    const opacity = node.querySelector<HTMLInputElement>(
      '.workbench-theme-slider input[type="range"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        opacity,
        "65",
      );
      opacity.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(preview?.style.getPropertyValue("--theme-picture-opacity")).toBe("65%");
    expect(preview?.style.getPropertyValue("--theme-chat-picture-opacity")).toBe("65%");
    expect(document.documentElement.dataset.themeWallpaper).toBeUndefined();
    await click(node, "保存为新主题");
    expect(mocks.save).toHaveBeenCalledWith({
      settings: {
        ...defaultWallpaperTheme,
        wallpaperOpacity: 65,
        chatWallpaperOpacity: 65,
        projectListOpacity: 34,
        colors: { light: { accent: "#476d94" }, dark: { accent: "#342638" } },
      },
      image,
    });
    expect(localStorage.getItem("codexBun.appearance.workbenchTheme")).toBe(id);
    expect(document.documentElement.dataset.themeWallpaper).toBe("home");
    expect(document.documentElement.dataset.themePalette).toBe("system");
    expect(document.documentElement.style.getPropertyValue("--theme-project-list-opacity")).toBe(
      "34%",
    );
    await click(node, "导入主题包");
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe(
      "主题包不兼容",
    );
    expect(document.documentElement.dataset.themeWallpaper).toBe("home");
    const imported = "12345678-9032-4729-8999-772a472c7d9c";
    mocks.import.mockResolvedValue({
      ...saved,
      id: imported,
      settings: { ...saved.settings, palette: "paper-blue" },
    });
    await click(node, "导入主题包");
    expect(localStorage.getItem("codexBun.appearance.workbenchTheme")).toBe(imported);
    expect(document.documentElement.dataset.themePalette).toBe("paper-blue");
    const themes = node.querySelector('option[value="default"]')!
      .parentElement as HTMLSelectElement;
    await act(async () => {
      themes.value = "default";
      themes.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.documentElement.dataset.themeWallpaper).toBeUndefined();
    expect(localStorage.getItem("codexBun.appearance.workbenchTheme")).toBe("default");
    expect([...themes.options].some((option) => option.value === imported)).toBe(true);
    await act(async () => {
      themes.value = imported;
      themes.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => controls.render(<WorkbenchTheme />));
    expect(document.documentElement.dataset.themeWallpaper).toBe("home");
  } finally {
    await act(async () => controls.unmount());
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
    localStorage.clear();
    node.remove();
    vi.unstubAllGlobals();
  }
});

test("continues the active draft and preserves it when the theme picker is canceled or imports a theme", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const picker = Promise.withResolvers<StoredWallpaperTheme | null>();
  const id = "99c741f4-9a98-48d2-8947-c82d190d0e0f";
  const theme = { id, settings: { ...defaultWallpaperTheme, name: "导入主题" } };
  const key = "codexBun.appearance.workbenchTheme";
  mocks.import.mockReturnValueOnce(picker.promise).mockResolvedValueOnce(theme);
  localStorage.clear();

  try {
    await act(async () => root.render(<WorkbenchThemeSetting />));
    await click(node, "新建主题");
    const editor = node.querySelector(".workbench-theme-editor")!;
    const name = [...editor.querySelectorAll("label")].find(
      (label) => label.textContent?.trim() === "主题名称",
    )?.control as HTMLInputElement;
    expect(document.activeElement).toBe(name);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(name, "草稿");
      name.dispatchEvent(new Event("input", { bubbles: true }));
      const scene = editor.querySelector('option[value="chat"]')!
        .parentElement as HTMLSelectElement;
      scene.value = "chat";
      scene.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(node, "继续编辑");
    expect(document.activeElement).toBe(name);
    expect(name.value).toBe("草稿");

    const importButton = buttonNamed(node, "导入主题包")!;
    importButton.focus();
    await click(node, "导入主题包");
    expect(buttonNamed(node, "正在导入…")?.disabled).toBe(true);
    importButton.blur();
    await act(async () => picker.resolve(null));
    expect(document.activeElement).toBe(importButton);
    expect(node.querySelector("[role=status], [role=alert]")).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    expect(name.value).toBe("草稿");

    await click(node, "导入主题包");
    expect(node.querySelector("[role=status]")?.textContent).toBe("已导入并应用「导入主题」");
    expect(localStorage.getItem(key)).toBe(id);
    expect(node.querySelector(".workbench-theme-editor")).toBe(editor);
    expect(name.value).toBe("草稿");
    expect(editor.querySelector("[role=img]")?.getAttribute("aria-label")).toBe("长对话外观预览");
    expect(buttonNamed(node, "编辑副本")).toBeUndefined();
    await click(node, "取消");
    expect(document.activeElement).toBe(buttonNamed(node, "新建主题"));
    expect(localStorage.getItem(key)).toBe(id);
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    node.remove();
    vi.unstubAllGlobals();
  }
});

test("manages duplicate imports by id, preserves selection on failure and falls back only after removing the active theme", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const key = "codexBun.appearance.workbenchTheme";
  const first = "44c741f4-9a98-48d2-8947-c82d190d0e0f";
  const second = "55c741f4-9a98-48d2-8947-c82d190d0e0f";
  mocks.import
    .mockResolvedValueOnce({ id: first, settings: { ...defaultWallpaperTheme, name: "暮色" } })
    .mockResolvedValueOnce({
      id: second,
      originalName: "暮色",
      settings: { ...defaultWallpaperTheme, name: "暮色（2）" },
    });
  mocks.remove
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error("主题正在使用"))
    .mockResolvedValueOnce(true);
  const icon = (name: string) =>
    act(async () => {
      node.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click();
    });
  const proto = HTMLDialogElement.prototype;
  const missing = (["showModal", "close"] as const).filter((key) => !proto[key]);
  for (const key of missing)
    Object.defineProperty(proto, key, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = key === "showModal";
      },
    });
  try {
    await act(async () =>
      root.render(
        <>
          <WorkbenchTheme />
          <WorkbenchThemeSetting />
        </>,
      ),
    );
    await click(node, "导入主题包");
    await click(node, "导入主题包");
    expect(node.querySelector("[role=status]")?.textContent).toContain(
      "已有同名主题，已另存并应用「暮色（2）」",
    );
    await click(node, "管理主题");
    expect(node.querySelector("dialog[open]")).not.toBeNull();
    expect(node.querySelectorAll(".theme-tile-remove")).toHaveLength(2);
    expect(node.querySelectorAll(".theme-tile-select")).toHaveLength(3);
    expect(node.querySelectorAll(".theme-sample")).toHaveLength(6);
    expect(node.querySelector(".theme-gallery")?.textContent).not.toContain("内置");
    await icon("应用主题：暮色");
    expect(localStorage.getItem(key)).toBe(first);
    await icon("应用主题：暮色（2）");
    await icon("删除主题：暮色");
    expect(document.activeElement).toBe(buttonNamed(node, "取消"));
    await click(node, "取消");
    expect(mocks.remove).not.toHaveBeenCalled();
    await icon("删除主题：暮色");
    await click(node, "确认删除");
    expect(mocks.remove).toHaveBeenLastCalledWith(first);
    expect(localStorage.getItem(key)).toBe(second);
    expect(node.querySelector(`option[value="${first}"]`)).toBeNull();
    await icon("删除主题：暮色（2）");
    await click(node, "确认删除");
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toBe(
      "主题正在使用",
    );
    expect(localStorage.getItem(key)).toBe(second);
    await click(node, "确认删除");
    expect(mocks.remove).toHaveBeenLastCalledWith(second);
    expect(localStorage.getItem(key)).toBe("default");
    expect(document.documentElement.dataset.workbenchTheme).toBeUndefined();
    expect(node.querySelectorAll(".theme-tile-remove")).toHaveLength(0);
    await icon("关闭主题库");
    expect(node.querySelector("dialog")).toBeNull();
  } finally {
    for (const key of missing) Reflect.deleteProperty(proto, key);
    await act(async () => root.unmount());
    localStorage.clear();
    node.remove();
    vi.unstubAllGlobals();
  }
});
