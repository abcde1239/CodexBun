// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, type ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";
import { Home } from "@renderer/features/home/components/Home";
import { FullAccessAvailabilitySetting } from "@renderer/features/settings/components/permissions/FullAccessAvailabilitySetting";
import { SideChatPanel } from "@renderer/features/sidechat/components/SideChatPanel";

const rpc = vi.hoisted(() => ({
  request: {
    getConversationHistory: vi.fn(),
    getMainChatPermissionModes: vi.fn(),
    getFullAccessAvailability: vi.fn(),
    setFullAccessAvailability: vi.fn(),
    diagnoseAutoReviewPrerequisites: vi.fn(),
    getPlanModeAvailability: vi.fn(),
    getScopedComputerEnabled: vi.fn(),
    submitMessage: vi.fn(),
    sendSideChat: vi.fn(),
    decideCommandApproval: vi.fn(),
    interruptTurn: vi.fn(),
  },
  listeners: new Set<(message: DesktopConversationEvent) => void>(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request: rpc.request }),
  subscribeConversation: (listener: (message: DesktopConversationEvent) => void) => {
    rpc.listeners.add(listener);
    return () => rpc.listeners.delete(listener);
  },
}));

const modalOpened = vi.fn();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  // jsdom has no native dialog top layer; assert the component requests it and requires consent.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        modalOpened();
        this.setAttribute("open", "");
      },
    },
    close: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute("open");
        this.dispatchEvent(new Event("close"));
      },
    },
  });
  rpc.request.getConversationHistory.mockResolvedValue([]);
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "full-access"]);
  rpc.request.getPlanModeAvailability.mockResolvedValue({ available: true });
  rpc.request.getScopedComputerEnabled.mockResolvedValue(true);
  rpc.request.submitMessage.mockImplementation(async ({ requestId }) => ({ requestId }));
  rpc.request.sendSideChat.mockResolvedValue({ text: "侧聊回复" });
  rpc.request.interruptTurn.mockResolvedValue({ requested: true });
  ({ container, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, container);
  localStorage.clear();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const noop = () => {};
const props: ComponentProps<typeof Home> = {
  workspace: { name: "项目甲", path: "project-a" },
  desktop: true,
  selecting: false,
  switching: false,
  loading: false,
  busy: false,
  selectionVersion: 0,
  error: "",
  navigationLock: "",
  navigationError: "",
  projectsError: "",
  projectsLoaded: true,
  registeredProjectCount: 1,
  projects: [],
  navigation: { activeThreadId: null, threads: [] },
  choose: async () => false,
  chooseForNewChat: async () => false,
  refresh: async () => {},
  setNavigationLock: noop,
  projectNavigationLock: "",
  setProjectNavigationLock: noop,
  refreshProjects: async () => {},
  onOpenProject: noop,
  onActivate: async () => false,
  activate: async () => false,
};
const render = (overrides: Partial<typeof props> = {}) =>
  act(async () =>
    root.render(
      <>
        <Home {...props} {...overrides} />
        <SideChatPanel workspacePath={overrides.workspace?.path ?? "project-a"} />
      </>,
    ),
  );
const mainForm = () => container.querySelector<HTMLFormElement>(".chat-composer")!;
const trigger = () => mainForm().querySelector<HTMLButtonElement>(".composer-permission-trigger")!;
const permissionPanel = () => document.getElementById(trigger().getAttribute("popovertarget")!)!;
const readOnlyChoice = () =>
  permissionPanel().querySelector<HTMLButtonElement>(".composer-permission-read-only")!;
const choice = (label: string) =>
  [...permissionPanel().querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(label),
  )!;
const autoChoice = () => choice("帮我批准");
const fullChoice = () => choice("完全访问");
const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find(
    (b) => b.textContent?.trim() === label,
  )!;
async function chooseFull() {
  await click(fullChoice());
  await click(dialogButton("允许此对话"));
}
const click = (button: HTMLButtonElement) => act(async () => button.click());
async function keyDown(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => target.dispatchEvent(event));
  return event.defaultPrevented;
}
async function simulateNativePermissionOpen() {
  // jsdom does not implement the Popover API. Simulate the browser's open state and toggle
  // notification, leaving focus, selection, and keyboard traversal to the component.
  const panel = permissionPanel();
  const matches = panel.matches.bind(panel);
  let open = true;
  panel.style.display = "block";
  vi.spyOn(panel, "matches").mockImplementation((selector) =>
    selector === ":popover-open" ? open : matches(selector),
  );
  Object.defineProperty(panel, "hidePopover", {
    configurable: true,
    value: () => {
      open = false;
      panel.style.removeProperty("display");
    },
  });
  trigger().focus();
  await act(async () => {
    panel.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
  });
  return () => open;
}
function expectPermission(label: string) {
  expect(trigger().getAttribute("aria-label")).toBe(`当前对话权限：${label}`);
}
function setDraft(form: HTMLFormElement, text: string) {
  const input = form.querySelector("textarea")!;
  editTextarea(input, text);
}
const send = (form = mainForm(), text = "问题") =>
  act(async () => {
    setDraft(form, text);
    form.requestSubmit();
  });
const draft = () => mainForm().querySelector("textarea")!.value;
const imageNames = () =>
  [...mainForm().querySelectorAll<HTMLButtonElement>(".composer-attachment-thumb")].map(
    ({ title }) => title,
  );
const addImage = async (name: string) => {
  // Only the PNG magic bytes are needed by the shared input validator.
  const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, {
    type: "image/png",
  });
  const picker = mainForm().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, "files", { value: [file], configurable: true });
  const read = Promise.withResolvers<void>();
  class ObservedReader extends FileReader {
    override readAsDataURL(blob: Blob) {
      this.addEventListener("loadend", () => read.resolve(), { once: true });
      super.readAsDataURL(blob);
    }
  }
  const OriginalReader = globalThis.FileReader;
  vi.stubGlobal("FileReader", ObservedReader);
  try {
    await act(async () => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      await read.promise;
    });
  } finally {
    vi.stubGlobal("FileReader", OriginalReader);
  }
};
const emit = (event: DesktopConversationEvent["event"]) =>
  act(async () => {
    const { requestId, workspacePath } = rpc.request.submitMessage.mock.lastCall![0];
    for (const listener of rpc.listeners) listener({ requestId, workspacePath, event });
  });
const turn = { threadId: "thread", turnId: "turn" };

test("confirmed full access stays in main chat across consecutive sends", async () => {
  await render();
  const panel = permissionPanel();
  expect(panel.getAttribute("popover")).toBe("auto");
  expect(panel.querySelector("h2")?.textContent).toBe("应如何批准 CodexBun 操作？");
  expect(panel.textContent).toContain("仅影响聊天工具。电脑操控单独授权。");
  expect(autoChoice().disabled).toBe(true);
  expect(autoChoice().textContent).toContain("当前宿主未提供此模式");
  expect(choice("请求批准").disabled).toBe(true);
  expect(choice("请求批准").textContent).toContain("当前宿主未提供此模式");

  expectPermission("只读");
  expect(fullChoice().getAttribute("aria-pressed")).toBe("false");
  expect(readOnlyChoice().getAttribute("aria-pressed")).toBe("true");
  expect(readOnlyChoice().textContent).toContain("当前为只读");

  await click(fullChoice());
  const confirmation = document.querySelector("dialog[open]")!;
  expect(confirmation.querySelector("h2")?.textContent).toBe("要开启完全访问权限吗？");
  expect([...confirmation.querySelectorAll("li strong")].map((item) => item.textContent)).toEqual([
    "文件和文件夹",
    "终端命令",
    "互联网和已连接的应用",
  ]);
  const descriptions = confirmation
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");
  expect(descriptions).toContain("无需逐项批准");
  expect(descriptions).toContain("敏感信息泄露");
  expect(document.activeElement).toBe(dialogButton("取消"));
  expectPermission("只读");
  await click(dialogButton("取消"));
  expectPermission("只读");

  await chooseFull();
  expectPermission("完全访问权限");
  expect(fullChoice().getAttribute("aria-pressed")).toBe("true");
  expect(fullChoice().querySelector(".composer-permission-check")).toBeTruthy();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger());

  const side = container.querySelector<HTMLFormElement>(".sidechat form")!;
  expect(side.querySelector(".composer-permissions")).toBeNull();
  await send(side);
  expect(rpc.request.sendSideChat).toHaveBeenCalledExactlyOnceWith(
    { requestId: expect.any(String), workspacePath: "project-a", text: "问题" },
    { maxRequestTime: Infinity },
  );
  expectPermission("完全访问权限");

  await send();
  expect(rpc.request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "project-a",
    requestId: expect.any(String),
    expectedThreadId: null,
    text: "问题",
    permissionMode: "full-access",
  });
  expectPermission("完全访问权限");
  expect(trigger().disabled).toBe(true); // Receipt alone is not a terminal event.
  await emit({ type: "completed", ...turn });
  await send();
  expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
    expectedThreadId: turn.threadId,
    permissionMode: "full-access",
  });
});

test("browsing permission choices moves focus only; Escape returns focus and preserves the draft", async () => {
  await render();
  await act(async () => setDraft(mainForm(), "未发送的草稿"));

  const isOpen = await simulateNativePermissionOpen();
  expect(document.activeElement).toBe(readOnlyChoice());
  expect(await keyDown(readOnlyChoice(), "ArrowDown")).toBe(true);
  expect(document.activeElement).toBe(fullChoice());
  expect(await keyDown(fullChoice(), "End")).toBe(true);
  expect(document.activeElement).toBe(readOnlyChoice());
  expect(await keyDown(readOnlyChoice(), "ArrowUp")).toBe(true);
  expect(document.activeElement).toBe(fullChoice());
  expect(await keyDown(fullChoice(), "Tab")).toBe(false);
  expectPermission("只读");
  expect(readOnlyChoice().getAttribute("aria-pressed")).toBe("true");
  expect(fullChoice().getAttribute("aria-pressed")).toBe("false");
  expect(readOnlyChoice().querySelector('[aria-hidden="true"]')?.textContent).toContain("✓");

  expect(await keyDown(fullChoice(), "Escape")).toBe(true);
  expect(isOpen()).toBe(false);
  expect(document.activeElement).toBe(trigger());
  expect(draft()).toBe("未发送的草稿");
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
});

test("running, awaiting approval, and stopping lock selection through the terminal event", async () => {
  await render();
  await send();
  expect(trigger().disabled).toBe(true);
  await emit({ type: "turn", ...turn });
  await emit({
    type: "fileApprovalRequested",
    ...turn,
    approvalKey: "approval",
    itemId: "item",
    changes: [],
    reason: null,
  });
  expect(container.textContent).toContain("等待文件变更审批");
  expect(container.querySelector("form.chat-composer")).toBeNull();
  expect(container.querySelector(".chat-transcript .file-approval")).toBeNull();
  await emit({ type: "fileApprovalClosed", ...turn, itemId: "item", approvalKey: "approval" });
  expectPermission("只读");
  await click(mainForm().querySelector<HTMLButtonElement>('button[aria-label="停止回复"]')!);
  expect(container.textContent).toContain("正在停止回复");
  expect(trigger().disabled).toBe(true);
  await emit({ type: "interrupted", ...turn });
  expect(trigger().disabled).toBe(false);
  await chooseFull();
  expectPermission("完全访问权限");
});

test("navigation disables choices; unrelated blank route and project changes do not inherit consent", async () => {
  await render();
  await chooseFull();
  await render({ switching: true });
  expect(trigger().disabled).toBe(true);
  expect(fullChoice().disabled).toBe(true);
  await render({ selectionVersion: 1 });
  expect(trigger().disabled).toBe(false);
  expectPermission("只读");

  await chooseFull();
  const nextProject = { workspace: { path: "project-b", name: "项目乙" }, selectionVersion: 1 };
  await render(nextProject);
  expectPermission("只读");
  expect(trigger().disabled).toBe(true);
  await send();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();

  // A new navigation snapshot confirms that the target project has a blank route.
  await render({ ...nextProject, navigation: { activeThreadId: null, threads: [] } });
  expect(trigger().disabled).toBe(false);
  expectPermission("只读");
  await send();
  expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
    workspacePath: "project-b",
  });
  expect(rpc.request.submitMessage.mock.lastCall?.[0]).not.toHaveProperty("permissionMode");
});

test.each([
  ["read-only", "submit RPC rejection"],
  ["full-access", "submit RPC rejection"],
  ["full-access", "terminal error before turn start"],
])(
  "%s permission validation failure retains the full draft without retry (%s)",
  async (mode, failure) => {
    const rejected = Promise.withResolvers<{ requestId: string }>();
    if (failure === "submit RPC rejection")
      rpc.request.submitMessage.mockReturnValueOnce(rejected.promise);
    await render();
    await addImage("原图片.png");
    if (mode === "full-access") await chooseFull();
    await send(mainForm(), "原文字");
    expect(draft()).toBe("");
    expect(imageNames()).toEqual([]);
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
      text: "原文字",
      images: ["data:image/png;base64,iVBORw0KGgo="],
      ...(mode === "full-access" ? { permissionMode: mode } : {}),
    });
    if (failure === "submit RPC rejection") {
      await act(async () => rejected.reject(new Error("权限验证失败")));
    } else {
      await emit({ type: "error", message: "权限验证失败" });
    }
    expect(container.textContent).toContain("权限验证失败");
    expect(draft()).toBe("原文字");
    expect(imageNames()).toEqual(["原图片.png"]);
    expectPermission(mode === "full-access" ? "完全访问权限" : "只读");
    expect(trigger().disabled).toBe(false);
    expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
  },
);

test.each(["turn starts", "permission denied"])(
  "verification does not overwrite edits while pending (%s)",
  async (outcome) => {
    await render();
    await addImage("原图片.png");
    await chooseFull();
    await send(mainForm(), "原文字");
    await addImage("刚加入的图片.png");
    await act(async () => setDraft(mainForm(), "刚输入的新草稿"));
    if (outcome === "permission denied") await act(async () => setDraft(mainForm(), ""));
    if (outcome === "turn starts") {
      await emit({ type: "turn", ...turn });
      expect(draft()).toBe("刚输入的新草稿");
      expect(imageNames()).toEqual(["刚加入的图片.png"]);
    } else {
      await emit({ type: "error", message: "权限验证失败" });
      // Deliberately cleared text must not be restored over this new draft.
      expect(draft()).toBe("");
      expect(imageNames()).toEqual(["原图片.png", "刚加入的图片.png"]);
    }
    expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
  },
);

test.each(["read-only adapter", "discovery failure"])(
  "%s never enables approval or blocks read-only sending",
  async (failure) => {
    const discovery = Promise.withResolvers<string[]>();
    rpc.request.getMainChatPermissionModes.mockReturnValue(discovery.promise);
    await render();
    expect(fullChoice().disabled).toBe(true);
    expect(fullChoice().textContent).toContain("正在检查此项目的权限");
    expect(trigger().disabled).toBe(false);
    // The fixture mounts both Chat and SideChatPanel. Each reads its workspace modes.
    expect(rpc.request.getMainChatPermissionModes.mock.calls).toEqual([
      [{ workspacePath: "project-a" }],
      [{ workspacePath: "project-a" }],
    ]);
    await act(async () => {
      if (failure === "discovery failure") discovery.reject(new Error("no connection"));
      else discovery.resolve(["read-only"]);
    });
    expect(fullChoice().disabled).toBe(true);
    expect(autoChoice().disabled).toBe(true);
    expect(fullChoice().textContent).toContain(
      failure === "discovery failure" ? "无法读取此项目的权限" : "当前宿主未提供此模式",
    );
    expect(readOnlyChoice().disabled).toBe(false);
    await act(async () => setDraft(mainForm(), "未发送的草稿"));
    const isOpen = await simulateNativePermissionOpen();
    expect(document.activeElement).toBe(readOnlyChoice());
    await keyDown(readOnlyChoice(), "End");
    if (failure === "discovery failure")
      expect(document.activeElement?.textContent).toBe("重新读取权限");
    else expect(document.activeElement).toBe(readOnlyChoice());
    await keyDown(fullChoice(), "Enter");
    await click(fullChoice());
    expect(isOpen()).toBe(true);
    expect(draft()).toBe("未发送的草稿");
    expectPermission("只读");
    expect(rpc.request.submitMessage).not.toHaveBeenCalled();
    await send();
    expect(rpc.request.submitMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspacePath: "project-a", text: "问题" }),
    );
    expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("permissionMode");
  },
);

test("explicit diagnosis announces a blocker without changing permission or sending the draft", async () => {
  rpc.request.diagnoseAutoReviewPrerequisites.mockResolvedValue({
    available: false,
    reason: "updateRequired",
  });
  await render();
  await act(async () => setDraft(mainForm(), "未发送"));
  await click(choice("了解更多"));
  expect(rpc.request.diagnoseAutoReviewPrerequisites).not.toHaveBeenCalled();
  await click(dialogButton("检查 Windows 沙箱状态"));
  expect(rpc.request.diagnoseAutoReviewPrerequisites).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "project-a",
  });
  expect(container.querySelector("dialog [role=status]")?.textContent).toContain(
    "Windows 沙箱需要更新",
  );
  await click(dialogButton("知道了"));
  expect(document.activeElement).toBe(trigger());
  expect(autoChoice().disabled).toBe(true);
  expectPermission("只读");
  expect(draft()).toBe("未发送");
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
});

test("full access opens native confirmation; cancel preserves read-only and the draft", async () => {
  await render();
  await act(async () => setDraft(mainForm(), "未发送"));
  await click(fullChoice());
  expect(modalOpened).toHaveBeenCalledOnce();
  expectPermission("只读");
  expect(dialogButton("允许此对话")).toBeTruthy();
  await click(dialogButton("取消"));
  expect(document.querySelector("dialog[open]")).toBeNull();
  expectPermission("只读");
  expect(draft()).toBe("未发送");
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
});

test("hides read-only by default and retains the draft when the host has no available approval mode", async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  await render();
  expectPermission("选择权限");
  expect(permissionPanel().querySelector(".composer-permission-read-only")).toBeNull();
  expect(permissionPanel().querySelectorAll("button[data-mode]")).toHaveLength(3);
  await send(mainForm(), "保留这条消息");
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(draft()).toBe("保留这条消息");
  await chooseFull();
  await send();
  expect(rpc.request.submitMessage.mock.lastCall?.[0].permissionMode).toBe("full-access");
  expectPermission("完全访问权限");
});

test("disabling visibility preserves the selected read-only chat tier when sending", async () => {
  await render();
  await click(readOnlyChoice());
  await act(async () => {
    localStorage.setItem("codexBun.permissions.showReadOnly", "off");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "codexBun.permissions.showReadOnly",
        storageArea: localStorage,
      }),
    );
  });
  expectPermission("只读");
  expect(readOnlyChoice().disabled).toBe(true);
  await send();
  expect(rpc.request.submitMessage).toHaveBeenCalledOnce();
  expect(rpc.request.submitMessage.mock.lastCall?.[0]).not.toHaveProperty("permissionMode");
});

test.each(["request-approval", "auto-review"] as const)(
  "sends exactly the normal mode advertised by this project (%s)",
  async (mode) => {
    localStorage.removeItem("codexBun.permissions.showReadOnly");
    rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", mode, "full-access"]);
    await render();
    expectPermission(mode === "request-approval" ? "请求批准" : "帮我批准");
    await send();
    expect(rpc.request.submitMessage.mock.lastCall?.[0].permissionMode).toBe(mode);
  },
);

const saved = (id: string, selectionVersion = 0): Partial<typeof props> => ({
  navigation: { activeThreadId: id, threads: [] },
  selectionVersion,
});

test.each([
  ["new project chat", props.workspace, null],
  ["existing project chat", props.workspace, "existing-thread"],
  ["projectless chat", { name: "无项目", path: "local-chat:fixture", kind: "projectless" }, null],
] satisfies [string, typeof props.workspace, string | null][])(
  "selects and submits the same Computer candidate in a %s",
  async (_label, workspace, threadId) => {
    const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
    rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "request-approval"]);
    try {
      await render({ workspace, navigation: { activeThreadId: threadId, threads: [] } });
      const field = mainForm().querySelector("textarea")!;
      await act(async () => {
        field.focus();
        setDraft(mainForm(), "@comp");
      });
      expect(
        mainForm().querySelector('[role="option"][aria-selected="true"]')?.textContent,
      ).toContain("操控桌面应用和网页");
      await keyDown(field, "Enter");
      expect(field.value).toBe("@Computer ");
      expect(rpc.request.submitMessage).not.toHaveBeenCalled();
      const text = "@Computer 告诉我计算器显示的结果";
      await send(mainForm(), text);
      expect(rpc.request.submitMessage).toHaveBeenCalledOnce();
      expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
        workspacePath: workspace?.path,
        expectedThreadId: threadId,
        permissionMode: "request-approval",
        computerUse: true,
        text,
      });
    } finally {
      platform.mockRestore();
    }
  },
);

test("the host setting controls Computer selection and submission in an open chat", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  rpc.request.getScopedComputerEnabled.mockResolvedValue(false);
  const changeSetting = (enabled: boolean) =>
    act(async () => {
      window.dispatchEvent(new CustomEvent("codexbun-scoped-computer", { detail: { enabled } }));
    });
  try {
    await render();
    const form = mainForm();
    const field = form.querySelector("textarea")!;
    await act(async () => {
      field.focus();
      setDraft(form, "@comp");
    });
    expect(form.querySelector('[role="option"]')).toBeNull();

    await changeSetting(true);
    expect(form.querySelector('[role="option"]')?.textContent).toContain("操控桌面应用和网页");
    await keyDown(field, "Enter");
    const text = "@Computer 查看窗口";
    await act(async () => setDraft(form, text));

    await changeSetting(false);
    await act(async () => form.requestSubmit());
    expect(field.value).toBe(text);
    expect(document.querySelector(".app-notifications")?.textContent).toContain(
      "当前无法提交电脑任务",
    );
    expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
  }
});

test("Full Access confirmation enables selecting and sending a local Computer task", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  try {
    await render({ projects: [{ name: "项目甲", path: "project-a" }] });
    await click(readOnlyChoice());
    await chooseFull();
    expectPermission("完全访问权限");
    const field = mainForm().querySelector("textarea")!;
    await act(async () => {
      field.focus();
      setDraft(mainForm(), "@comp");
    });
    expect(container.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain(
      "电脑",
    );
    await keyDown(field, "Enter");
    expect(field.value).toBe("@Computer ");
    const text = "@Computer 打开计算器并告诉我显示的数字。";
    await send(mainForm(), text);
    expect(rpc.request.submitMessage).toHaveBeenCalledOnce();
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
      workspacePath: "project-a",
      expectedThreadId: null,
      permissionMode: "full-access",
      computerUse: true,
      text,
    });
    expect(container.textContent).not.toContain("请选择「请求批准」或「完全访问」后发送电脑任务");
  } finally {
    platform.mockRestore();
  }
});

test("a Computer submission can stop once it has an engine turn", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "request-approval"]);
  const route = {
    projects: [{ name: "项目甲", path: "project-a" }],
    refresh: vi.fn(async () => {}),
  };
  await render(route);
  await click(readOnlyChoice());
  const prompt = "@Computer 打开计算器，输入 12 + 34，按等号并告诉我结果。";
  async function selectComputer() {
    const field = mainForm().querySelector("textarea")!;
    await act(async () => {
      field.focus();
      setDraft(mainForm(), "@comp");
    });
    await keyDown(field, "Enter");
    expect(field.value).toBe("@Computer ");
  }
  await selectComputer();
  await send(mainForm(), prompt);
  expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
    computerUse: true,
    expectedThreadId: null,
    text: prompt,
  });
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("permissionMode");
  const { workspacePath, requestId } = rpc.request.submitMessage.mock.lastCall![0];
  const stop = () => mainForm().querySelector<HTMLButtonElement>('button[aria-label="停止回复"]')!;
  expect(stop()).toBeNull();
  const progress = "正在准备电脑任务…";
  expect(container.querySelector('.chat-working-status [role="status"]')?.textContent).toBe(
    progress,
  );
  const display = {
    threadId: "01960e2a-54cd-7f50-8e97-be31b6f469c9",
    turnId: "computer-engine-turn",
  };
  const approval = {
    type: "commandApprovalRequested",
    ...display,
    approvalKey: "open",
    itemId: "calculator",
    command: "打开计算器",
    cwd: workspacePath,
    reason: "允许打开计算器？",
    hasRuleSuggestion: false,
  } as const;
  await emit({ type: "turn", ...display });
  await emit(approval);
  const card = () => container.querySelector<HTMLElement>(".approval-dock .file-approval");
  expect(card()?.textContent).toContain(approval.reason);
  expect(container.querySelector('.chat-status [role="status"]')?.textContent).toBe("等待命令审批");
  await click(card()!.querySelector(".approval-accept")!);
  expect(rpc.request.decideCommandApproval).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    requestId,
    ...display,
    approvalKey: "open",
    itemId: "calculator",
    decision: "accept",
  });
  expect(card()).toBeNull();
  const second = {
    ...display,
    approvalKey: "press",
    itemId: "button",
  };
  await emit({ ...approval, ...second });
  expect(card()?.textContent).toContain(approval.reason);
  await emit({ type: "commandApprovalClosed", ...second });
  expect(card()).toBeNull();
  expect(rpc.request.decideCommandApproval).toHaveBeenCalledTimes(1);
  expect(draft()).toBe("");
  expect(stop().disabled).toBe(false);
  await click(stop());
  expect(stop().disabled).toBe(true);
  await click(stop());
  expect(rpc.request.interruptTurn).toHaveBeenCalledExactlyOnceWith({
    workspacePath,
    requestId,
    ...display,
  });
  await act(async () => setDraft(mainForm(), "保留新草稿"));
  await emit({ type: "interrupted", ...display });
  expect(route.refresh).toHaveBeenCalled();
  const completedRefreshes = route.refresh.mock.calls.length;
  await emit({ type: "delta", ...display, text: "迟到回复" });
  expect(container.textContent).not.toContain("迟到回复");
  expect(route.refresh).toHaveBeenCalledTimes(completedRefreshes);
  expect(container.textContent).not.toContain(progress);
  expect(stop()).toBeNull();
  expect(draft()).toBe("保留新草稿");
  await send(mainForm(), "保留新草稿");
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("computerUse");
  expect(rpc.request.submitMessage.mock.lastCall![0].expectedThreadId).toBe(display.threadId);
  await render({ ...route, ...saved(display.threadId) });
  await emit({ type: "completed", threadId: display.threadId, turnId: "real-turn" });
  await selectComputer();
  await send(mainForm(), prompt);
  const retry = rpc.request.submitMessage.mock.lastCall![0];
  expect(retry).toMatchObject({
    computerUse: true,
    text: prompt,
    expectedThreadId: display.threadId,
  });
  expect(retry.requestId).not.toBe(requestId);
  await emit({ type: "error", message: "任务启动失败。" });
  expect(draft()).toBe(prompt);
  await act(async () => mainForm().requestSubmit());
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(4);
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("computerUse");
});
const remount = () => act(async () => root.render(null));

test.each(["catalog first", "turn first"])(
  "Home persists blank-chat consent only after both binding receipts (%s)",
  async (order) => {
    localStorage.removeItem("codexBun.permissions.showReadOnly");
    await render();
    await chooseFull();
    await send();
    const confirmTurn = () => emit({ type: "turn", ...turn });
    const bind = () => render(saved(turn.threadId));
    if (order === "catalog first") {
      await bind();
      expectPermission("选择权限");
      expect(localStorage.length).toBe(0);
      await confirmTurn();
    } else {
      await confirmTurn();
      expect(localStorage.length).toBe(0);
      await bind();
    }
    expectPermission("完全访问权限");
    await emit({ type: "completed", ...turn });
    await render(saved("other", 1));
    expectPermission("选择权限");
    await render(saved(turn.threadId, 2));
    expectPermission("完全访问权限");
    await remount();
    await render(saved(turn.threadId));
    expectPermission("完全访问权限");
    await send(mainForm(), "返回后发送");
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
      expectedThreadId: turn.threadId,
      permissionMode: "full-access",
    });
    await emit({ type: "completed", ...turn, turnId: "second" });
    await render({ selectionVersion: 1 });
    expectPermission("选择权限");
    await render({
      ...saved(turn.threadId, 2),
      workspace: { path: "project-b", name: "项目乙" },
    });
    expectPermission("选择权限");
  },
);

test.each(["foreign turn", "failed before turn", "navigation"])(
  "blank consent cannot attach after %s",
  async (outcome) => {
    localStorage.removeItem("codexBun.permissions.showReadOnly");
    await render();
    await chooseFull();
    await send();
    if (outcome === "foreign turn") {
      await emit({ type: "turn", ...turn, threadId: "foreign" });
      await render(saved(turn.threadId));
    } else {
      await render(saved(turn.threadId));
      if (outcome === "navigation") {
        await render(saved("other", 1));
        await emit({ type: "turn", ...turn });
      } else {
        await emit({ type: "error", message: "未确认回合" });
        await emit({ type: "turn", ...turn });
      }
    }
    expectPermission("选择权限");
    await remount();
    await render(saved(turn.threadId));
    expectPermission("选择权限");
    expect(localStorage.length).toBe(0);
  },
);

test("the General switch refreshes an open composer's saved full-access choice after host acknowledgment", async () => {
  let enabled = true;
  rpc.request.getFullAccessAvailability.mockResolvedValue(true);
  rpc.request.getMainChatPermissionModes.mockImplementation(async () =>
    enabled ? ["full-access", "read-only"] : ["read-only"],
  );
  rpc.request.setFullAccessAvailability.mockRejectedValueOnce(new Error("disk unavailable"));
  rpc.request.setFullAccessAvailability.mockImplementation(
    async (input) => (enabled = input.enabled),
  );
  await act(async () =>
    root.render(
      <>
        <Home {...props} {...saved(turn.threadId)} />
        <FullAccessAvailabilitySetting />
      </>,
    ),
  );
  const toggle = container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(toggle.checked).toBe(true);
  await chooseFull();
  await act(async () => toggle.click());
  expect(toggle.checked).toBe(true);
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "无法保存完全访问设置",
  );
  await act(async () => toggle.click());
  expect(toggle.checked).toBe(false);
  expect(fullChoice().disabled).toBe(true);
  await send(mainForm(), "等待重新选择");
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  await act(async () => toggle.click());
  expect(fullChoice().disabled).toBe(false);
  expectPermission("完全访问权限");
});

test("manual review replaces full access and survives reload without implicit downgrade", async () => {
  await render(saved(turn.threadId));
  await chooseFull();
  await remount();
  rpc.request.getMainChatPermissionModes.mockResolvedValue([
    "read-only",
    "request-approval",
    "auto-review",
  ]);
  await render(saved(turn.threadId));
  expect(fullChoice().disabled).toBe(true);
  expectPermission("完全访问权限");
  await send(mainForm(), "等待重新选择");
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(draft()).toBe("等待重新选择");

  await click(choice("请求批准"));
  await remount();
  rpc.request.getMainChatPermissionModes.mockResolvedValue([
    "auto-review",
    "request-approval",
    "full-access",
  ]);
  await render(saved(turn.threadId));
  expectPermission("请求批准");
  await send();
  expect(rpc.request.submitMessage.mock.lastCall?.[0].permissionMode).toBe("request-approval");

  await remount();
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["auto-review", "full-access"]);
  await render(saved(turn.threadId));
  expectPermission("请求批准");
  await send();
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
  await click(fullChoice());
  expect(dialogButton("允许此对话")).toBeTruthy();
});

test.each([false, true])(
  "projectless composer defaults to approval and can submit explicit read-only (switch=%s)",
  async (switchToReadOnly) => {
    if (switchToReadOnly) localStorage.setItem("codexBun.permissions.showReadOnly", "on");
    else localStorage.removeItem("codexBun.permissions.showReadOnly");
    rpc.request.getMainChatPermissionModes.mockResolvedValue(["request-approval", "read-only"]);
    await render({ workspace: { kind: "projectless", name: "本地聊天", path: "local-chat:test" } });
    expectPermission("请求批准");
    if (switchToReadOnly) await click(readOnlyChoice());
    await send();
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
      workspacePath: "local-chat:test",
      expectedThreadId: null,
      permissionMode: switchToReadOnly ? "read-only" : "request-approval",
    });
  },
);

test("a cross-window permission change preserves the separately selected Plan", async () => {
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "request-approval"]);
  await render(saved(turn.threadId));
  await click(readOnlyChoice());
  const add = mainForm().querySelector<HTMLButtonElement>('button[aria-label="添加文件等内容"]')!;
  await act(async () => {
    add.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F10",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const plan = mainForm().querySelector<HTMLButtonElement>(
    'button[aria-label="计划模式（下一条消息）"]',
  )!;
  await click(plan);
  expect(mainForm().textContent).toContain("下条消息将请求计划模式");
  const key = Object.keys(localStorage).find((entry) =>
    entry.startsWith("codexBun.mainChat.permission."),
  )!;
  await act(async () => {
    localStorage.setItem(key, "request-approval");
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
  });
  expectPermission("请求批准");
  expect(mainForm().textContent).toContain("下条消息将请求计划模式");
  await send();
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
  expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
    expectedThreadId: turn.threadId,
    permissionMode: "request-approval",
    options: { collaborationMode: "plan" },
  });
});

test.each([
  ["read-only", "只读"],
  ["request-approval", "请求批准"],
  ["auto-review", "帮我批准"],
  ["full-access", "完全访问权限"],
] as const)(
  "/plan works locally with %s and applies to the next send only",
  async (mode, label) => {
    rpc.request.getMainChatPermissionModes.mockResolvedValue([
      "read-only",
      "request-approval",
      "auto-review",
      "full-access",
    ]);
    await render(saved(turn.threadId));
    if (mode === "full-access") await chooseFull();
    else await click(mode === "read-only" ? readOnlyChoice() : choice(label));
    expectPermission(label);
    await act(async () => setDraft(mainForm(), "/plan"));
    await act(async () => mainForm().requestSubmit());
    expect(draft()).toBe("");
    expect(rpc.request.submitMessage).not.toHaveBeenCalled();
    expect(mainForm().textContent).toContain("下条消息将请求计划模式");
    await send();
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
      options: { collaborationMode: "plan" },
    });
    const sentPermission = () =>
      rpc.request.submitMessage.mock.lastCall?.[0].permissionMode ?? "read-only";
    expect(sentPermission()).toBe(mode);
    await emit({ type: "turn", ...turn });
    await emit({ type: "completed", ...turn });
    await send();
    expect(rpc.request.submitMessage).toHaveBeenCalledTimes(2);
    expect(sentPermission()).toBe(mode);
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).not.toHaveProperty("options");
  },
);

test("/plan can be selected by keyboard before a send permission is available", async () => {
  localStorage.removeItem("codexBun.permissions.showReadOnly");
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only"]);
  await render(saved(turn.threadId));
  expectPermission("选择权限");
  const editor = mainForm().querySelector("textarea")!;
  await act(async () => {
    editor.focus();
    setDraft(mainForm(), "/plan");
  });
  expect(mainForm().querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain(
    "计划模式",
  );
  await keyDown(editor, "Enter");
  expect(draft()).toBe("");
  expect(mainForm().textContent).toContain("下条消息将请求计划模式");
  await send();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  expect(draft()).toBe("问题");
});

test("a saved mode cannot be used against stale history for a different thread", async () => {
  await render(saved(turn.threadId));
  await chooseFull();
  await remount();
  rpc.request.getConversationHistory.mockResolvedValueOnce([
    { threadId: "foreign", turnId: "old", prompt: "old", status: "completed", events: [] },
  ]);
  await render(saved(turn.threadId));
  expect(container.textContent).toContain("返回的记录不属于当前对话。");
  expect(container.textContent).not.toContain("old");
  expectPermission("完全访问权限");
  expect(trigger().disabled).toBe(true);
  await send();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
});

test("the terminal card sends its scoped decision from the chat", async () => {
  await render();
  await send();
  await emit({ type: "turn", ...turn });
  await act(async () => setDraft(mainForm(), "下一条草稿"));
  await addImage("待发送.png");
  await emit({
    type: "commandApprovalRequested",
    ...turn,
    itemId: "run",
    approvalKey: "one",
    command: "git status",
    cwd: "project-a",
    reason: "允许查看变更吗？",
    hasRuleSuggestion: false,
  });
  await emit({
    type: "fileApprovalRequested",
    ...turn,
    itemId: "patch",
    approvalKey: "two",
    changes: [],
    reason: "编辑说明",
  });
  expect(container.querySelectorAll(".file-approval")).toHaveLength(1);
  expect(container.querySelector(".chat-transcript .file-approval, form.chat-composer")).toBeNull();
  const card = container.querySelector<HTMLElement>(".file-approval")!;
  expect(card.textContent).toContain("git status");
  expect(container.textContent).toContain("等待命令审批");
  await click(card.querySelector(".approval-split button")!);
  expect(rpc.request.decideCommandApproval).toHaveBeenCalledExactlyOnceWith({
    ...turn,
    itemId: "run",
    approvalKey: "one",
    workspacePath: "project-a",
    requestId: rpc.request.submitMessage.mock.calls[0][0].requestId,
    decision: "accept",
  });
  expect(container.querySelector(".approval-dock")?.textContent).toContain("编辑说明");
  expect(container.querySelector("form.chat-composer")).toBeNull();
  await emit({ type: "fileApprovalClosed", ...turn, itemId: "patch", approvalKey: "two" });
  expect(draft()).toBe("下一条草稿");
  expect(imageNames()).toContain("待发送.png");
  expect(container.querySelector(".file-approval")).toBeNull();
});

test("a new chat uses the selected default, binds it on the first turn and leaves other chats alone", async () => {
  localStorage.setItem("codexBun.permissions.defaultMode", "auto-review");
  rpc.request.getMainChatPermissionModes.mockResolvedValue([
    "read-only",
    "request-approval",
    "auto-review",
  ]);
  await render();
  expectPermission("帮我批准");
  await send();
  expect(rpc.request.submitMessage.mock.lastCall?.[0].permissionMode).toBe("auto-review");
  await emit({ type: "turn", ...turn });
  await render(saved(turn.threadId));
  await emit({ type: "completed", ...turn });
  await remount();
  localStorage.setItem("codexBun.permissions.defaultMode", "read-only");
  await render(saved(turn.threadId));
  expectPermission("帮我批准");
  await render(saved("existing", 1));
  expectPermission("请求批准");
  await render({ selectionVersion: 2 });
  expectPermission("只读");
});

test("unavailable new-chat default waits for a manual choice and never grants full access", async () => {
  localStorage.setItem("codexBun.permissions.defaultMode", "auto-review");
  await render();
  expectPermission("选择权限");
  await send();
  expect(rpc.request.submitMessage).not.toHaveBeenCalled();
  await click(readOnlyChoice());
  await send();
  expect(rpc.request.submitMessage).toHaveBeenCalledOnce();
});

test.each([
  { message: "unexpected status 401 Unauthorized", hint: "供应商凭据有效" },
  { message: "unexpected status 403 Forbidden", hint: "有权访问所选模型" },
  {
    message: "HTTP 403 Forbidden: cause: 账户余额不足，请充值后再使用。",
    hint: "检查所选供应商的余额",
  },
  { message: "HTTP 429 Too Many Requests", hint: "限制了请求频率" },
  { message: "unexpected status 502 Bad Gateway", hint: "供应商或代理暂时" },
  { message: "HTTP 503 Service Unavailable", hint: "供应商或代理暂时" },
  { message: "HTTP 504 Gateway Timeout", hint: "检查网络" },
  { message: "read ECONNRESET", hint: "检查网络" },
  { message: "HTTP 400: maximum context length exceeded", hint: "上下文上限" },
  { message: "HTTP 404: model_not_found", hint: "切换模型" },
  { message: "HTTP 404 Not Found", hint: "检查代理地址" },
  { message: "HTTP 402 Payment Required", hint: "检查所选供应商的余额" },
  { message: "HTTP 413 Payload Too Large", hint: "附件大小" },
  { message: "供应商暂时拒绝请求", failureKind: "quota", hint: "检查所选供应商的余额" },
  { message: "处理文件 403 时触发了未知的本地错误", hint: undefined },
] as const)("keeps partial chat output and makes $message actionable", async (entry) => {
  await render({ projects: [{ name: "项目甲", path: "project-a" }] });
  await click(readOnlyChoice());
  await send();
  await emit({ type: "turn", ...turn });
  await emit({ type: "delta", ...turn, itemId: "partial", text: "保留的部分回复" });
  await emit({
    type: "error",
    confirmedFailure: true,
    durationMs: 75000,
    message: entry.message,
    ...("failureKind" in entry && { failureKind: entry.failureKind }),
  });
  const cards = container.querySelectorAll('.chat-turn-error[role="alert"]');
  expect(cards).toHaveLength(1);
  expect(cards[0]?.textContent).toContain(entry.message);
  const hint = cards[0]?.querySelector(".chat-turn-error-hint");
  if (entry.hint) expect(hint?.textContent).toContain(entry.hint);
  else expect(hint).toBeNull();
  const failed = cards[0]?.closest(".chat-turn");
  expect(failed?.querySelector(".chat-reply")?.textContent).toContain("保留的部分回复");
  expect(failed?.querySelector(".chat-turn-duration")?.textContent).toContain("用时");
  expect(rpc.request.submitMessage).toHaveBeenCalledOnce();
});

test("keeps a disconnected turn with partial output unconfirmed without dispatching it again", async () => {
  await render({ projects: [{ name: "项目甲", path: "project-a" }] });
  await click(readOnlyChoice());
  await send();
  await emit({ type: "turn", ...turn });
  await emit({ type: "delta", ...turn, itemId: "partial", text: "已保留的部分输出" });
  await emit({
    type: "error",
    recoveryStatus: "unknown",
    message: "无法核实原回合结果，不会自动重试。",
  });
  expect(container.querySelector(".chat-turn-error")).toBeNull();
  expect(container.querySelector(".chat-reply")?.textContent).toContain("已保留的部分输出");
  expect(container.querySelector(".chat-turn .chat-status")?.textContent).toContain(
    "无法核实原回合结果",
  );
  expect(rpc.request.submitMessage).toHaveBeenCalledOnce();
});

test("failed Computer task has one inline reason and can be edited without engine rollback", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  await render({ projects: [{ name: "项目甲", path: "project-a" }] });
  await click(readOnlyChoice());
  await chooseFull();
  const field = mainForm().querySelector("textarea")!;
  await act(async () => {
    field.focus();
    setDraft(mainForm(), "@comp");
  });
  await keyDown(field, "Enter");
  await send(mainForm(), "@Computer 打开页面");
  await emit({ type: "error", confirmedFailure: true, message: "页面已变化" });
  expect(container.querySelector(".chat-user-prompt .computer-icon")).not.toBeNull();
  expect(container.textContent?.split("页面已变化")).toHaveLength(2);
  const failure = container.querySelectorAll('.chat-turn-error[role="alert"]');
  expect(failure).toHaveLength(1);
  expect(failure[0]?.getAttribute("aria-label")).toBe("电脑操控未完成");
  expect(failure[0]?.textContent).toBe("页面已变化");
  expect(failure[0]?.closest(".chat-turn")?.querySelector(".chat-reply")).toBeNull();
  expect(container.textContent).not.toContain("回复失败");
  await click(container.querySelector<HTMLButtonElement>('button[aria-label="编辑消息"]')!);
  const form = container.querySelector<HTMLFormElement>(".chat-user-editor")!;
  expect(form.querySelector("textarea")!.value).toBe("@Computer 打开页面");
  await act(async () => editTextarea(form.querySelector("textarea")!, "@Computer 查看当前页面"));
  await act(async () => form.requestSubmit());
  expect(rpc.request.submitMessage.mock.lastCall![0]).toMatchObject({
    text: "@Computer 查看当前页面",
  });
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("computerUse");
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("editFrom");
  expect(container.textContent).not.toContain("页面已变化");
});

test("editing an earlier failed Computer task keeps later results and appends a fresh request", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  await render({ projects: [{ name: "项目甲", path: "project-a" }] });
  await click(readOnlyChoice());
  await chooseFull();
  for (const name of ["网页一", "网页二", "计算器"]) {
    const field = mainForm().querySelector("textarea")!;
    await act(async () => {
      field.focus();
      setDraft(mainForm(), "@comp");
    });
    await keyDown(field, "Enter");
    await send(mainForm(), "@Computer 打开" + name);
    if (name === "计算器") {
      const identity = { threadId: "01960e2a-54cd-7f50-8e97-be31b6f469c9", turnId: "calculate" };
      await emit({ type: "turn", ...identity });
      await emit({ type: "delta", ...identity, text: "计算结果为 42" });
      await emit({ type: "completed", ...identity });
    } else {
      await emit({ type: "error", confirmedFailure: true, message: "页面已变化" });
    }
  }
  expect(container.querySelectorAll(".chat-user-prompt .computer-icon")).toHaveLength(3);
  const edits = container.querySelectorAll<HTMLButtonElement>('button[aria-label="编辑消息"]');
  expect(edits).toHaveLength(2);
  await click(edits[0]!);
  const form = container.querySelector<HTMLFormElement>(".chat-user-editor")!;
  await act(async () => editTextarea(form.querySelector("textarea")!, "@Computer 检查网页一"));
  await act(async () => form.requestSubmit());
  expect(rpc.request.submitMessage.mock.lastCall![0]).toMatchObject({
    text: "@Computer 检查网页一",
  });
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("computerUse");
  expect(container.textContent).toContain("计算结果为 42");
  expect(container.querySelectorAll(".chat-user-prompt .computer-icon")).toHaveLength(3);
});

test("typing a literal Computer prefix does not render or submit a tool selection", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  await render();
  await send(mainForm(), "@Computer 只是普通文字");
  expect(container.querySelector(".chat-user-prompt")?.textContent).toBe("@Computer 只是普通文字");
  expect(container.querySelector(".chat-user-prompt .computer-icon")).toBeNull();
  expect(rpc.request.submitMessage.mock.lastCall![0]).not.toHaveProperty("computerUse");
});

test("Computer inside a message keeps its selection with image attachments", async () => {
  const platform = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT 10.0");
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "request-approval"]);
  try {
    await render();
    await addImage("screen.png");
    const field = mainForm().querySelector("textarea")!;
    await act(async () => {
      field.focus();
      setDraft(mainForm(), "参考图片 @comp");
    });
    await keyDown(field, "Enter");
    expect(field.value).toBe("参考图片 @Computer ");
    await send(mainForm(), "参考图片 @Computer 查看窗口");
    expect(rpc.request.submitMessage.mock.lastCall?.[0]).toMatchObject({
      computerUse: true,
      images: [expect.any(String)],
    });
  } finally {
    platform.mockRestore();
  }
});

test("permission discovery can recover in place without remounting or granting a mode early", async () => {
  rpc.request.getMainChatPermissionModes.mockRejectedValue(new Error("offline"));
  await render();
  expect(fullChoice().disabled).toBe(true);
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "full-access"]);
  const retry = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent === "重新读取权限",
  )!;
  await act(async () => retry.click());
  expect(fullChoice().disabled).toBe(false);
});
