// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DefaultComposerModelSettings } from "@renderer/features/settings/components/composer/DefaultComposerModelSettings";
import { ComposerModelCatalogContext } from "@renderer/features/composer/hooks/useComposerModels";
import { createComposerModelCatalog } from "@renderer/features/composer/state/composerModelCatalog";
import { Chat } from "@renderer/features/threads/components/Chat";
import type { ComposerModel } from "@shared/composer/composerModel";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";

const request = vi.hoisted(() => ({
  getConversationHistory: vi.fn(),
  getMainChatPermissionModes: vi.fn(),
  getCcsFootprint: vi.fn(),
  listComposerModels: vi.fn(),
  submitMessage: vi.fn(),
}));
const listeners = new Set<(message: DesktopConversationEvent) => void>();
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
  subscribeConversation(listener: (message: DesktopConversationEvent) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

const catalog: ComposerModel[] = [
  { id: "one", label: "模型一", efforts: ["low", "high"], defaultEffort: "low", isDefault: true },
  { id: "two", label: "模型二", efforts: ["medium"], defaultEffort: "medium", isDefault: false },
];
const settingsPath = "settings-project";
const targetPath = "chat-project";
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let modelCatalog: ReturnType<typeof createComposerModelCatalog>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  request.getCcsFootprint.mockResolvedValue("unknown");
  request.getConversationHistory.mockResolvedValue([]);
  request.getMainChatPermissionModes.mockResolvedValue(["read-only"]);
  request.listComposerModels.mockResolvedValue(catalog);
  request.submitMessage.mockResolvedValue({ requestId: "ack" });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  modelCatalog = createComposerModelCatalog();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const render = (node: ReactNode) =>
  act(async () =>
    root.render(
      <ComposerModelCatalogContext.Provider value={modelCatalog}>
        {node}
      </ComposerModelCatalogContext.Provider>,
    ),
  );
const modelSelect = () => container.querySelector<HTMLSelectElement>('[name="default-model"]')!;
const effortSelect = () => container.querySelector<HTMLSelectElement>('[name="default-effort"]')!;
const select = (control: HTMLSelectElement, value: string) =>
  act(async () => {
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
async function setDefaults() {
  await act(async () => modelCatalog.preload(settingsPath));
  await render(<DefaultComposerModelSettings workspacePath={settingsPath} />);
  await select(modelSelect(), "one");
  await select(effortSelect(), "high");
  expect(request.submitMessage).not.toHaveBeenCalled();
}
function form() {
  return container.querySelector<HTMLFormElement>("form.chat-composer")!;
}
const edit = (value: string) =>
  act(async () => {
    const textarea = form().querySelector("textarea")!;
    editTextarea(textarea, value);
  });
const send = () => act(async () => form().requestSubmit());

async function chooseModel(name: string) {
  await act(async () => {
    const trigger = form().querySelector<HTMLButtonElement>(".composer-model-trigger")!;
    const panel = document.getElementById(trigger.getAttribute("popovertarget")!)!;
    // jsdom does not activate native popovers. Supply the event emitted on open.
    panel.dispatchEvent(
      Object.assign(new Event("beforetoggle"), { oldState: "closed", newState: "open" }),
    );
    panel.style.display = "block";
    panel.querySelector<HTMLButtonElement>(".composer-model-entry")!.click();
  });
  await act(async () => {
    const button = [...form().querySelectorAll<HTMLButtonElement>(".composer-model-choice")].find(
      (item) => item.textContent?.trim() === name,
    );
    expect(button).toBeDefined();
    button?.click();
  });
}

test("saved defaults are used by the actual new-chat submit, not applied to later turns", async () => {
  await setDefaults();
  await render(null);
  await render(<DefaultComposerModelSettings workspacePath={settingsPath} />);
  expect(modelSelect().value).toBe("one");
  expect(effortSelect().value).toBe("high");

  const targetCatalog = Promise.withResolvers<ComposerModel[]>();
  request.listComposerModels.mockReturnValueOnce(targetCatalog.promise);
  modelCatalog = createComposerModelCatalog();
  void modelCatalog.preload(targetPath);
  await render(<Chat workspacePath={targetPath} projectHome={null} />);
  await edit("First turn");
  await send();
  expect(request.submitMessage).not.toHaveBeenCalled();
  await render(<Chat workspacePath={targetPath} projectHome />);
  await send();
  expect(request.submitMessage).not.toHaveBeenCalled();
  await act(async () => targetCatalog.resolve(catalog));
  expect(form().querySelector(".composer-model-trigger")?.textContent).toContain("模型一");
  await send();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: targetPath,
    requestId: expect.any(String),
    expectedThreadId: null,
    text: "First turn",
    options: { model: "one", effort: "high" },
  });
  const [{ requestId }] = request.submitMessage.mock.calls[0];
  await act(async () => {
    for (const receive of listeners)
      receive({
        workspacePath: targetPath,
        requestId,
        event: { type: "completed", threadId: "new-thread", turnId: "turn-one" },
      });
  });
  await edit("Next turn");
  await send();
  expect(request.submitMessage.mock.calls[1]?.[0]).toEqual({
    workspacePath: targetPath,
    requestId: expect.any(String),
    expectedThreadId: "new-thread",
    text: "Next turn",
  });
});

test.each([
  { name: "模型二", options: { model: "two", effort: "medium" } },
  { name: "重置", options: undefined },
])("manual $name wins over the app defaults", async ({ name, options }) => {
  await setDefaults();
  await render(<Chat workspacePath={targetPath} projectHome />);
  if (options) await chooseModel(name);
  else
    await act(async () =>
      form().querySelector<HTMLButtonElement>(".composer-model-reset")!.click(),
    );
  await edit("Manual");
  await send();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: targetPath,
    requestId: expect.any(String),
    expectedThreadId: null,
    text: "Manual",
    ...(options ? { options } : {}),
  });
});

test("a restored thread keeps its routing and does not receive app defaults", async () => {
  await setDefaults();
  request.listComposerModels.mockClear();
  request.getConversationHistory.mockResolvedValueOnce([
    { threadId: "saved", turnId: "older", prompt: "Prior chat", status: "completed", events: [] },
  ]);
  await render(<Chat workspacePath={targetPath} />);
  await edit("Resume");
  await send();
  expect(request.listComposerModels).not.toHaveBeenCalled();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: targetPath,
    requestId: expect.any(String),
    expectedThreadId: "saved",
    text: "Resume",
  });
});

test.each([
  { label: "model disappeared", models: [catalog[1]], options: undefined },
  {
    label: "effort is incompatible",
    models: [{ ...catalog[0], efforts: ["low"] }],
    options: { model: "one" },
  },
  { label: "catalog is empty", models: [], options: undefined },
])("new chat safely falls back when $label", async ({ models, options }) => {
  await setDefaults();
  request.listComposerModels.mockResolvedValueOnce(models);
  await act(async () => modelCatalog.refresh(targetPath));
  await render(<Chat workspacePath={targetPath} projectHome />);
  if (options?.model) {
    expect(form().querySelector('input[type="range"]')).toBeNull();
    const choice = form().querySelector<HTMLButtonElement>('[aria-label="推理强度"] button')!;
    expect(choice.textContent).toBe("低");
    expect(choice.getAttribute("aria-pressed")).toBe("true");
    expect(form().querySelector(".composer-model-current")?.textContent).toBe("低");
    expect(choice.disabled).toBe(false);
  }
  await edit("Fallback");
  await send();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: targetPath,
    requestId: expect.any(String),
    expectedThreadId: null,
    text: "Fallback",
    ...(options ? { options } : {}),
  });
});

test("a manually selected model is retained for the next new chat", async () => {
  await act(async () => modelCatalog.preload(targetPath));
  await render(<Chat workspacePath={targetPath} projectHome />);
  await chooseModel("模型二");
  await render(null);
  await render(<Chat workspacePath={targetPath} projectHome />);
  await edit("Use recent model");
  await send();
  expect(request.submitMessage).toHaveBeenCalledWith(
    expect.objectContaining({ options: { model: "two", effort: "medium" } }),
  );
});

test("clearing the default model removes the app selection without pinning the catalog default", async () => {
  await setDefaults();
  const restore = [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "清除默认模型",
  )!;
  await act(async () => {
    restore.focus();
    restore.click();
  });
  expect(document.activeElement).toBe(restore);
  expect(modelSelect().value).toBe("");
  expect(effortSelect().disabled).toBe(true);
  request.listComposerModels.mockClear();
  await render(<Chat workspacePath={targetPath} projectHome />);
  await edit("Inherit");
  await send();
  expect(request.listComposerModels).not.toHaveBeenCalled();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: targetPath,
    requestId: expect.any(String),
    expectedThreadId: null,
    text: "Inherit",
  });
});

test("device footprint is not active management; a catalog marker stays scoped to its project", async () => {
  request.getCcsFootprint.mockResolvedValue("found");
  request.listComposerModels.mockResolvedValue({ models: catalog, ccsMarker: true });
  await modelCatalog.preload(settingsPath);
  await render(<DefaultComposerModelSettings workspacePath={settingsPath} />);
  expect(container.textContent).toContain("当前项目配置包含 CC Switch 标记");
  await render(<DefaultComposerModelSettings workspacePath={targetPath} />);
  expect(container.textContent).toContain("尚未确认其管理当前项目");
  expect(container.textContent).not.toContain("当前项目配置包含 CC Switch 标记");
  expect(request.submitMessage).not.toHaveBeenCalled();
});
