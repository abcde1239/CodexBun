// @vitest-environment jsdom
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  getWindowShortcutLabel,
  windowCommandLabels,
} from "@renderer/features/app/utils/windowCommands";
import { SettingsButton } from "@renderer/features/settings/components/controls/SettingsButton";
import { SettingsCenter } from "@renderer/features/settings/components/SettingsCenter";
import type { SettingsProjectsAdapter } from "@renderer/features/settings/components/projects/ProjectsSettings";
import { useComposerSubmitPreference } from "@renderer/features/settings/preferences/composerSubmitPreference";
import { useReadOnlyModePreference } from "@renderer/features/settings/preferences/readOnlyMode";
import { useWindowShortcutPreference } from "@renderer/features/settings/preferences/windowShortcutPreference";
import { version } from "../../../../package.json";

let container: HTMLDivElement;
let root: Root;
let narrow: boolean;
let scheme: EventTarget & { matches: boolean };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  narrow = false;
  scheme = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", (query: string) =>
    query.includes("color-scheme") ? scheme : { matches: narrow },
  );
  localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  container.remove();
});

function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = container.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element: ${selector}`);
  return node;
}

async function renderSettings(element: ReactNode) {
  await act(async () => root.render(element));
  await act(() => vi.dynamicImportSettled());
}

async function click(node: HTMLElement) {
  await act(async () => node.click());
}

async function changeSystemTheme(dark: boolean) {
  await act(async () => {
    scheme.matches = dark;
    scheme.dispatchEvent(new Event("change"));
  });
}

async function type(search: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, value);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function category(label: string) {
  const node = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find(
    (button) => button.textContent === label,
  );
  if (!node) throw new Error(`Missing settings category: ${label}`);
  return node;
}

test("settings visibility does not remount workbench children or replace a draft", async () => {
  const onClose = vi.fn();
  function Fixture() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <textarea defaultValue="本次草稿" />
        <div role="status">回合仍在运行</div>
        <SettingsButton onOpen={() => setOpen(true)} />
        <SettingsCenter
          open={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
        />
      </>
    );
  }
  await act(async () => root.render(<Fixture />));
  const draft = get<HTMLTextAreaElement>("textarea");
  const pending = get("[role='status']");
  expect(container.querySelector(".settings-center")).toBeNull();
  await click(get('[aria-label="设置"]'));
  await act(() => vi.dynamicImportSettled());
  const page = get(".settings-center");
  expect(page.tagName).toBe("SECTION");
  expect(container.querySelector("dialog, [aria-modal=true]")).toBeNull();
  expect(document.activeElement).toBe(get("input[type=search]"));
  expect(get("h3").textContent).toBe("权限");
  expect(page.textContent).not.toContain("权限模式说明");
  expect(page.textContent).not.toContain("自动审核器决定是否批准");
  expect(get<HTMLInputElement>('input[role="switch"]').checked).toBe(false);
  await act(async () =>
    get("input[type=search]").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(onClose).toHaveBeenCalledOnce();
  expect(container.querySelector(".settings-center")).toBeNull();
  expect(get("textarea")).toBe(draft);
  expect(draft.value).toBe("本次草稿");
  expect(get("[role='status']")).toBe(pending);
});

test("read-only opt-in persists and syncs across settings consumers, with visible save failure", async () => {
  const key = "codexBun.permissions.showReadOnly";
  localStorage.setItem(key, "unrecognized");
  function Subscriber() {
    const { enabled, saveError } = useReadOnlyModePreference();
    return <output data-read-only-preference>{`${enabled}/${saveError}`}</output>;
  }
  await renderSettings(
    <>
      <SettingsCenter onClose={vi.fn()} />
      <Subscriber />
    </>,
  );
  const toggle = get<HTMLInputElement>('input[role="switch"]');
  const subscriber = get("[data-read-only-preference]");
  expect(toggle.checked).toBe(false);
  expect(subscriber.textContent).toBe("false/false");

  await click(toggle);
  expect(localStorage.getItem(key)).toBe("on");
  expect(subscriber.textContent).toBe("true/false");
  await act(async () => {
    localStorage.setItem(key, "off");
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
  });
  expect(toggle.checked).toBe(false);
  expect(subscriber.textContent).toBe("false/false");

  const store = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked", "QuotaExceededError");
  });
  try {
    await click(toggle);
    expect(toggle.checked).toBe(true);
    expect(localStorage.getItem(key)).toBe("off");
    expect(subscriber.textContent).toBe("true/true");
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "未能保存",
    );
  } finally {
    store.mockRestore();
  }
  await click(toggle);
  expect(subscriber.textContent).toBe("false/false");
  expect(container.querySelector('.settings-center-section [role="status"]')).toBeNull();
});

test("shrinking a wide settings page keeps the selected detail unless search has focus", async () => {
  await renderSettings(<SettingsCenter onClose={vi.fn()} />);
  category("外观").focus();
  await click(category("外观"));
  narrow = true;
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
  });
  expect(get(".settings-center-detail").dataset.detail).toBe("true");
  narrow = false;
  await act(async () => {
    get<HTMLInputElement>("input[type=search]").focus();
  });
  expect(get(".settings-center-detail").dataset.detail).toBe("false");
});

test("search matches settings terms, shows no results, and opens narrow detail with a way back", async () => {
  narrow = true;
  await renderSettings(<SettingsCenter onClose={vi.fn()} />);
  const search = get<HTMLInputElement>("input[type=search]");
  await type(search, "主题 dark");
  expect(get("nav").querySelectorAll("button")).toHaveLength(1);
  await click(category("外观"));
  expect(get(".settings-center-detail").dataset.detail).toBe("true");
  expect(document.activeElement).toBe(get("h2"));
  expect(get<HTMLInputElement>('input[type="radio"]:checked').value).toBe("system");
  await click(get(".settings-center-back"));
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("主题 dark");
  await type(search, "no matches");
  expect(get("nav [role=status]").textContent).toMatch(/没有匹配/);
  expect(get("nav").querySelector("button")).toBeNull();
});

test("theme persists across mounts and follows system while the center is closed", async () => {
  const onClose = vi.fn();
  await renderSettings(<SettingsCenter onClose={onClose} />);
  await click(category("外观"));
  const themeMode = '[role="radiogroup"] input';
  expect(get<HTMLInputElement>(`${themeMode}:checked`).value).toBe("system");
  expect(document.documentElement.dataset.theme).toBe("light");
  await changeSystemTheme(true);
  expect(document.documentElement.dataset.theme).toBe("dark");
  await changeSystemTheme(false);
  expect(document.documentElement.dataset.theme).toBe("light");
  await click(get('input[type="radio"][value="dark"]'));
  expect(localStorage.getItem("codexBun.appearance")).toBe("dark");
  await changeSystemTheme(true);
  await changeSystemTheme(false);
  expect(get<HTMLInputElement>(`${themeMode}:checked`).value).toBe("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  await renderSettings(<SettingsCenter key="remount" onClose={onClose} />);
  await click(category("外观"));
  expect(get<HTMLInputElement>('input[type="radio"]:checked').value).toBe("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  await click(get('input[type="radio"][value="system"]'));
  await act(async () =>
    root.render(<SettingsCenter key="remount" open={false} onClose={onClose} />),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(document.documentElement.dataset.theme).toBe("light");
  await changeSystemTheme(true);
  expect(document.documentElement.dataset.theme).toBe("dark");
});

test("an unrecognized saved theme falls back to the live system setting", async () => {
  localStorage.setItem("codexBun.appearance", "obsolete-theme");
  await changeSystemTheme(true);
  await renderSettings(<SettingsCenter onClose={vi.fn()} />);
  await click(category("外观"));
  expect(get<HTMLInputElement>('input[type="radio"]:checked').value).toBe("system");
  expect(document.documentElement.dataset.theme).toBe("dark");
  await changeSystemTheme(false);
  expect(document.documentElement.dataset.theme).toBe("light");
});

test("unavailable storage permits a session-only theme and reports the save failure", async () => {
  const denied = () => {
    throw new DOMException("Storage disabled", "SecurityError");
  };
  const reads = vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
  try {
    await renderSettings(<SettingsCenter onClose={vi.fn()} />);
    await click(category("外观"));
    expect(get<HTMLInputElement>('input[type="radio"]:checked').value).toBe("system");
    await click(get('input[type="radio"][value="dark"]'));
    expect(get<HTMLInputElement>('input[type="radio"]:checked').value).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "未能保存外观偏好",
    );
  } finally {
    reads.mockRestore();
    writes.mockRestore();
  }
});

test("SettingsButton opens settings directly in the browser renderer", async () => {
  const onOpen = vi.fn();
  await act(async () => root.render(<SettingsButton iconOnly onOpen={onOpen} />));
  await click(get('[aria-label="设置"]'));
  expect(onOpen).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="menu"]')).toBeNull();
});

test("exposes window shortcuts from the common command map", async () => {
  function Fixture() {
    const preference = useWindowShortcutPreference();
    return <SettingsCenter onClose={vi.fn()} windowShortcutPreference={preference} />;
  }
  await renderSettings(<Fixture />);
  await click(category("键盘快捷键"));
  const rows = [...get(".settings-center-section").querySelectorAll("dl:first-of-type > div")];
  expect(
    rows.map((row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("kbd")?.textContent,
    ]),
  ).toContainEqual([windowCommandLabels.openSettings, getWindowShortcutLabel("openSettings")]);
  const filter = get<HTMLInputElement>('input[aria-label="搜索快捷键"]');
  await type(filter, "Ctrl+N");
  expect(get(".window-shortcut-settings dl").querySelectorAll("dt")).toHaveLength(1);
  expect(get(".window-shortcut-settings dt").textContent).toBe(windowCommandLabels.newChat);
  await type(filter, "不存在的组合键");
  expect(container.querySelector(".window-shortcut-settings")).toBeNull();
  expect(get(".settings-center-section [role=status]").textContent).toContain("没有匹配");
});

test("the searchable Notifications switch defaults on and restores the saved choice", async () => {
  const key = "codexBun.notifications.sidebarUnreadBadge";
  localStorage.setItem(key, "obsolete-value");
  const onClose = vi.fn();
  await renderSettings(<SettingsCenter onClose={onClose} />);
  await type(get("input[type=search]"), "未读 badge");
  expect(get("nav").querySelectorAll("button")).toHaveLength(1);
  await click(category("通知"));
  const toggle = get<HTMLInputElement>('input[type="checkbox"][role="switch"]');
  expect(category("通知").getAttribute("aria-current")).toBe("page");
  expect(toggle.checked).toBe(true);
  expect(document.getElementById(toggle.getAttribute("aria-labelledby")!)?.textContent).toBe(
    "显示未读角标",
  );
  expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.textContent).toMatch(
    /项目通知仍会记录并可打开查看，不影响审批或系统通知/,
  );
  await click(get("label.settings-center-switch-row strong"));
  expect(toggle.checked).toBe(false);
  expect(localStorage.getItem(key)).toBe("off");
  expect(localStorage.getItem("codexBun.appearance")).toBeNull();

  await act(async () => root.unmount());
  root = createRoot(container);
  await renderSettings(<SettingsCenter onClose={onClose} initialSection="notifications" />);
  const restored = get<HTMLInputElement>('[role="switch"]');
  expect(restored.checked).toBe(false);

  // jsdom does not create a second desktop window; write as a peer and deliver its event.
  await act(async () => {
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage }));
  });
  expect(restored.checked).toBe(true);
});

test("a failed Notifications save remains applied in this window and is reported", async () => {
  const onClose = vi.fn();
  await renderSettings(<SettingsCenter onClose={onClose} initialSection="notifications" />);
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage disabled", "SecurityError");
  });
  try {
    await click(get('[role="switch"]'));
    expect(get<HTMLInputElement>('[role="switch"]').checked).toBe(false);
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toMatch(
      /未能保存通知偏好/,
    );
    await act(async () => root.render(<SettingsCenter open={false} onClose={onClose} />));
    await renderSettings(<SettingsCenter onClose={onClose} initialSection="notifications" />);
    expect(get<HTMLInputElement>('[role="switch"]').checked).toBe(false);
  } finally {
    writes.mockRestore();
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage }));
    });
  }
  expect(get<HTMLInputElement>('[role="switch"]').checked).toBe(true);
  expect(container.querySelector('.settings-center-section [role="status"]')).toBeNull();
});

async function selectPreference(label: string, value: string) {
  const select = [...container.querySelectorAll<HTMLSelectElement>("select")].find(
    (node) =>
      document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent === label,
  );
  if (!select) throw new Error(`Missing preference: ${label}`);
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function updatePeerPreference(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
}

test("font settings control independent renderer tokens and restore across settings close or mount", async () => {
  localStorage.setItem("codexBun.appearance.codeFont", "obsolete-value");
  const onClose = vi.fn();
  const rootElement = document.documentElement;
  await renderSettings(<SettingsCenter initialSection="appearance" onClose={onClose} />);
  expect(rootElement.dataset.codeFont).toBeUndefined();
  await selectPreference("界面字体", "system");
  await selectPreference("代码字体", "cascadia");
  expect(localStorage.getItem("codexBun.appearance.uiFont")).toBe("system");
  expect(localStorage.getItem("codexBun.appearance.codeFont")).toBe("cascadia");
  expect(rootElement.dataset.uiFont).toBe("system");
  expect(rootElement.dataset.codeFont).toBe("cascadia");
  await act(async () => root.render(<SettingsCenter open={false} onClose={onClose} />));
  expect(rootElement.dataset.codeFont).toBe("cascadia");
  await renderSettings(<SettingsCenter key="new-window" onClose={onClose} />);
  expect(rootElement.dataset.codeFont).toBe("cascadia");
  await act(async () => updatePeerPreference("codexBun.appearance.codeFont", null));
  expect(rootElement.dataset.codeFont).toBeUndefined();
  expect(rootElement.dataset.uiFont).toBe("system");
});

test("when persistence fails the chosen font remains applied and reports the failure", async () => {
  await renderSettings(<SettingsCenter initialSection="appearance" onClose={vi.fn()} />);
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage disabled", "SecurityError");
  });
  try {
    await selectPreference("代码字体", "cascadia");
    expect(document.documentElement.dataset.codeFont).toBe("cascadia");
    expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
      "未能保存字体偏好",
    );
  } finally {
    writes.mockRestore();
    await act(async () => updatePeerPreference("codexBun.appearance.codeFont", null));
  }
  expect(document.documentElement.dataset.codeFont).toBeUndefined();
  expect(container.querySelector("[role='status']")).toBeNull();
});

test("composer setting is capability-gated and updates other consumers and shortcut help", async () => {
  function Consumer() {
    const { mode } = useComposerSubmitPreference();
    return <output data-testid="composer-consumer">{mode}</output>;
  }
  const onClose = vi.fn();
  const render = (composerSubmitPreferenceEnabled: boolean) =>
    renderSettings(
      <>
        <Consumer />
        <SettingsCenter
          onClose={onClose}
          composerSubmitPreferenceEnabled={composerSubmitPreferenceEnabled}
        />
      </>,
    );
  await render(false);
  expect(get("nav").textContent).not.toContain("输入区");
  await render(true);
  await type(get("input[type=search]"), "发送 composer");
  expect(get("nav").querySelectorAll("button")).toHaveLength(1);
  await click(category("输入区"));
  await selectPreference("发送快捷键", "ctrl-enter");
  expect(get("[data-testid='composer-consumer']").textContent).toBe("ctrl-enter");
  expect(localStorage.getItem("codexBun.composer.submitKey")).toBe("ctrl-enter");
  await type(get("input[type=search]"), "");
  await click(category("键盘快捷键"));
  expect(get(".settings-center-content").textContent).toContain("发送消息Ctrl+Enter");
  expect(get(".settings-center-content").textContent).toContain("插入新行Enter");
  await act(async () => updatePeerPreference("codexBun.composer.submitKey", "invalid"));
  expect(get("[data-testid='composer-consumer']").textContent).toBe("enter");
  expect(get(".settings-center-content").textContent).toContain("插入新行Shift+Enter");
});

test("follow-up modes are searchable in Settings and the saved choice survives reopening", async () => {
  const settings = <SettingsCenter composerSubmitPreferenceEnabled onClose={vi.fn()} />;
  const mode = (value: string) => get<HTMLInputElement>(`input[type=radio][value=${value}]`);
  await renderSettings(settings);
  await type(get("input[type=search]"), "引导");
  await click(category("输入区"));
  expect(mode("steer").checked).toBe(true);
  await click(mode("queue"));
  expect(mode("steer").checked).toBe(false);
  await renderSettings(null);
  await renderSettings(settings);
  await type(get("input[type=search]"), "排队");
  await click(category("输入区"));
  expect(mode("queue").checked).toBe(true);
  await click(mode("steer"));
  expect(localStorage.getItem("codexBun.composer.runningSubmitIntent")).toBe("steer");
});

function projectsAdapter(patch: Partial<SettingsProjectsAdapter> = {}): SettingsProjectsAdapter {
  return {
    items: [],
    registeredCount: 0,
    loaded: true,
    loadError: "",
    busy: false,
    blockedReason: "",
    choose: vi.fn(async () => false),
    refresh: vi.fn(async () => {}),
    ...patch,
  };
}

test("project settings distinguish loading, failure, inaccessible entries and confirmed empty", async () => {
  const onClose = vi.fn();
  const projects = projectsAdapter();
  const render = (patch: Partial<SettingsProjectsAdapter>) =>
    renderSettings(
      <SettingsCenter
        initialSection="projects"
        onClose={onClose}
        projects={{ ...projects, ...patch }}
      />,
    );
  await render({ loaded: false });
  expect(
    get("[role='status']").querySelector('.loading-skeleton[data-scene="label"]'),
  ).not.toBeNull();
  await render({ loaded: false, loadError: "主机暂时无法读取" });
  expect(document.querySelector('.app-notification [role="alert"]')!.textContent).toContain(
    "主机暂时无法读取",
  );
  await click(get('button[aria-label="重试"]'));
  expect(projects.refresh).toHaveBeenCalledOnce();
  await render({ registeredCount: 2 });
  expect(get("[role='status']").textContent).toBe("已登记 2 个项目，其中 2 个当前无法读取。");
  expect(container.querySelector(".settings-center-projects")).toBeNull();
  await render({ registeredCount: 2, items: [{ name: "青竹", path: "D:/青竹" }] });
  expect(get("[role='status']").textContent).toBe("已登记 2 个项目，其中 1 个当前无法读取。");
  expect(get(".settings-center-projects li > strong").textContent).toBe("青竹");
  expect(get(".settings-center-projects li > span").textContent).toBe("D:/青竹");
  await render({});
  expect(get("[role='status']").textContent).toBe("尚未登记项目。");
});

test("project folder picking respects workspace locks and forwards at most one pending action", async () => {
  const onClose = vi.fn();
  const selection = Promise.withResolvers<boolean>();
  const choose = vi.fn(() => selection.promise);
  const projects = projectsAdapter({ choose });
  const render = (blockedReason: string) =>
    renderSettings(
      <SettingsCenter
        initialSection="projects"
        onClose={onClose}
        projects={{ ...projects, blockedReason }}
      />,
    );
  await render("请先处理侧聊草稿。");
  const add = get<HTMLButtonElement>(".settings-center-action");
  expect(add.disabled).toBe(true);
  expect(get("[role='status']").textContent).toContain("侧聊草稿");
  await click(add);
  expect(choose).not.toHaveBeenCalled();
  await render("");
  await act(async () => {
    add.click();
    add.click();
  });
  expect(choose).toHaveBeenCalledOnce();
  expect(add.disabled).toBe(true);
  await act(async () => selection.resolve(false));
  expect(add.disabled).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
});

test("About shows the installed version and release notes without desktop-only actions on the web", async () => {
  await renderSettings(<SettingsCenter initialSection="about" onClose={vi.fn()} />);
  const about = get(".settings-center-content .about-settings");
  expect(about.querySelector("header")?.textContent).toContain(`版本 ${version}`);
  expect(about.textContent).not.toContain("界面构建模式");
  expect(about.querySelector("select")).toBeNull();
  expect([...about.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "查看发行说明",
  ]);
});

test("Git search gates and restores the workspace and history whitespace preview switch", async () => {
  const onClose = vi.fn();
  const render = (gitDiffPreferenceEnabled: boolean, key = "settings") =>
    renderSettings(
      <SettingsCenter
        key={key}
        onClose={onClose}
        gitDiffPreferenceEnabled={gitDiffPreferenceEnabled}
      />,
    );
  await render(false);
  await type(get("input[type=search]"), "git 空白");
  expect(get("nav").querySelector("button")).toBeNull();
  await render(true);
  await click(category("Git"));
  const whitespaceSwitch = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>("[role='switch']")).find(
      (input) =>
        document.getElementById(input.getAttribute("aria-labelledby")!)?.textContent ===
        "忽略空白更改",
    )!;
  const toggle = whitespaceSwitch();
  const description = document.getElementById(
    toggle.getAttribute("aria-describedby")!,
  )?.textContent;
  expect(description).toContain("在工作树差异和提交比较中忽略空白数量的变化");
  expect(toggle.checked).toBe(false);
  await click(toggle);
  expect(toggle.checked).toBe(true);
  await render(true, "reopened");
  await click(category("Git"));
  expect(whitespaceSwitch().checked).toBe(true);
});

test("agent settings require the active directory to remain registered", async () => {
  const projects = projectsAdapter({ items: [{ name: "同名", path: "D:/a" }], registeredCount: 1 });
  const render = (workspacePath: string) =>
    renderSettings(
      <SettingsCenter
        initialSection="agents"
        onClose={() => {}}
        projects={projects}
        codex={{ workspacePath }}
      />,
    );
  await render("D:/a");
  await click(category("配置"));
  await click(
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "项目子智能体并发设置",
    )!,
  );
  expect(container.querySelector("h2")?.textContent).toBe("智能体");
  expect(get("select")).toBeTruthy();
  await render("D:/b");
  expect(container.querySelector("select")).toBeNull();
  expect(container.textContent).toContain("请先选择一个已登记的项目");
});

test("groups available pages by their owner and searches the settings users can change", async () => {
  await renderSettings(
    <SettingsCenter
      onClose={vi.fn()}
      projects={projectsAdapter()}
      codex={{}}
      gitDiffPreferenceEnabled
      composerSubmitPreferenceEnabled
    />,
  );
  const labels = (group: string) =>
    [...get(`nav ul[aria-label="${group}"]`).querySelectorAll("button")].map(
      (button) => button.textContent,
    );
  expect([...get("nav").querySelectorAll("ul")].map((list) => list.ariaLabel)).toEqual([
    "应用",
    "编码",
    "CodexBun",
  ]);
  expect(labels("应用")).toEqual(["常规", "外观", "通知", "配置", "键盘快捷键", "输入区", "关于"]);
  expect(labels("编码")).toEqual(["Git", "环境", "Worktrees", "项目", "智能体"]);
  expect(labels("CodexBun")).toEqual(["跨端会话"]);
  const search = get<HTMLInputElement>("input[type=search]");
  for (const [term, expected] of [
    ["预载", ["Git · 全局预载", "环境 · 项目预载"]],
    ["Cloudflare", ["跨端会话"]],
    ["二维码", ["跨端会话"]],
    ["连接测试", []],
    ["SSH ping", []],
    ["Codex", ["配置"]],
    ["推理强度", ["配置"]],
    ["插件", []],
  ] as const) {
    await type(search, term);
    expect([...get("nav").querySelectorAll("button")].map((button) => button.textContent)).toEqual(
      expected,
    );
  }
});

test("the legacy Codex route opens new chat defaults and desktop pages require a host", async () => {
  await renderSettings(<SettingsCenter initialSection="codex" codex={{}} onClose={vi.fn()} />);
  expect(get("h2").textContent).toBe("配置");
  expect([...container.querySelectorAll("h3")].map((node) => node.textContent)).toEqual(
    expect.arrayContaining(["模型供应商", "新聊天默认参数"]),
  );
  await renderSettings(<SettingsCenter initialSection="mobile" onClose={vi.fn()} />);
  expect(get("h2").textContent).toBe("常规");
  expect(get("nav").textContent).not.toMatch(/跨端会话|连接|Worktrees|配置/);
});
