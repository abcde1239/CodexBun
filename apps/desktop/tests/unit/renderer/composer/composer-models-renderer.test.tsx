// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Chat } from "@renderer/features/threads/components/Chat";
import { SideChatPanel } from "@renderer/features/sidechat/components/SideChatPanel";
import { ComposerModelCatalogContext } from "@renderer/features/composer/hooks/useComposerModels";
import { createComposerModelCatalog } from "@renderer/features/composer/state/composerModelCatalog";
import type { ComposerModel } from "@shared/composer/composerModel";

const request = vi.hoisted(() => ({
  getConversationHistory: vi.fn(),
  listComposerModels: vi.fn(),
  submitMessage: vi.fn(),
  sendSideChat: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
  subscribeConversation: () => () => {},
}));
const catalog: ComposerModel[] = [
  {
    id: "one",
    label: "模型一",
    efforts: ["low", "high", "max", "ultra"],
    defaultEffort: "high",
    isDefault: false,
  },
  { id: "two", label: "模型二", efforts: ["medium"], defaultEffort: "low", isDefault: true },
];
let container: HTMLDivElement;
let root: Root;
let modelCatalog: ReturnType<typeof createComposerModelCatalog>;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  request.getConversationHistory.mockResolvedValue([]);
  request.sendSideChat.mockResolvedValue({ text: "侧聊回复" });
  request.submitMessage.mockResolvedValue({ requestId: "ack" });
  ({ container, root } = createRendererRoot());
  modelCatalog = createComposerModelCatalog();
});
afterEach(async () => {
  await removeRendererRoot(root, container);
  localStorage.clear();
  vi.unstubAllGlobals();
});
const render = (path: string) =>
  act(async () => {
    void modelCatalog.preload(path);
    root.render(
      <ComposerModelCatalogContext.Provider value={modelCatalog}>
        <div key={path}>
          <Chat workspacePath={path} />
          <SideChatPanel workspacePath={path} />
        </div>
      </ComposerModelCatalogContext.Provider>,
    );
  });
const form = (side = false) =>
  container.querySelector<HTMLFormElement>(side ? ".sidechat form" : "form.chat-composer")!;
const trigger = (side = false) =>
  form(side).querySelector<HTMLButtonElement>("button.composer-model-trigger")!;
const panel = (side = false) =>
  document.getElementById(trigger(side).getAttribute("popovertarget")!)!;
const modelEntry = (side = false) =>
  panel(side).querySelector<HTMLButtonElement>(".composer-model-entry")!;
const modelChoices = (side = false) => [
  ...panel(side).querySelectorAll<HTMLButtonElement>(".composer-model-list button"),
];
const selectedModel = (side = false) =>
  modelChoices(side).find((button) => button.getAttribute("aria-pressed") === "true")?.textContent;
const effort = (side = false) => panel(side).querySelector<HTMLInputElement>('input[type="range"]');
const click = (button: HTMLButtonElement) => act(async () => button.click());
const openSettings = (side = false) =>
  act(async () => {
    trigger(side).click();
    // jsdom has no native popover activation. Supply the opening event and make its contents focusable.
    const settings = panel(side);
    settings.dispatchEvent(
      Object.assign(new Event("beforetoggle"), { oldState: "closed", newState: "open" }),
    );
    settings.style.display = "block";
    settings.dispatchEvent(
      Object.assign(new Event("toggle"), { oldState: "closed", newState: "open" }),
    );
  });
const chooseModel = async (label: string, side = false) => {
  await click(modelEntry(side));
  const choices = panel(side).querySelectorAll<HTMLButtonElement>(
    ".composer-model-list:not([hidden]) button",
  );
  await click([...choices].find((button) => button.textContent === label)!);
};
const chooseEffort = (control: HTMLInputElement, step: number) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      control,
      String(step),
    );
    control.dispatchEvent(new Event("input", { bubbles: true }));
  });
const send = (side = false) =>
  act(async () => {
    const input = form(side).querySelector("textarea")!;
    editTextarea(input, "问题");
    form(side).requestSubmit();
  });

function trackModelPopover() {
  const settings = panel();
  const matches = settings.matches.bind(settings);
  let open = false;
  vi.spyOn(settings, "matches").mockImplementation((selector) =>
    selector === ":popover-open" ? open : matches(selector),
  );
  const showPopover = vi.fn(() => {
    settings.style.display = "block";
    open = true;
  });
  settings.showPopover = showPopover;
  settings.hidePopover = vi.fn(() => {
    settings.style.display = "none";
    open = false;
    settings.dispatchEvent(
      Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }),
    );
  });
  return showPopover;
}

test("slash suggestions open the existing model controls and preserve the rest of the draft", async () => {
  request.listComposerModels.mockResolvedValue(catalog);
  await render("A");
  const showPopover = trackModelPopover();
  const input = form().querySelector("textarea")!;
  await act(async () => {
    input.focus();
    const commandEnd = "保留草稿\n/mod".length;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "保留草稿\n/mod\n下一行",
    );
    input.setSelectionRange(commandEnd, commandEnd);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(form().querySelector('[role="option"] bdi')?.textContent).toBe("模型");
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(showPopover).toHaveBeenCalledWith({ source: trigger() });
  expect(document.activeElement).toBe(modelEntry());
  expect(modelEntry().getAttribute("aria-expanded")).toBe("true");
  expect(input.value).toBe("保留草稿\n\n下一行");
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    modelChoices()[0].click();
    modelEntry().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe("保留草稿\n".length);
  await act(async () => editTextarea(input, "/reas"));
  const reasoning = form().querySelector<HTMLElement>('[role="option"]')!;
  expect(reasoning.querySelector("bdi")?.textContent).toBe("推理强度");
  await act(async () => reasoning.click());
  expect(document.activeElement).toBe(effort());
  expect(input.value).toBe("");
  expect(effort()?.getAttribute("aria-valuetext")).toBe("高");
  expect(request.submitMessage).not.toHaveBeenCalled();
  await chooseEffort(effort()!, 0);
  await send();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "A",
    requestId: expect.any(String),
    text: "问题",
    options: { model: "one", effort: "low" },
  });
});

test("exact model commands route through form submit and unavailable choices do not send", async () => {
  request.listComposerModels.mockResolvedValue([catalog[0]]);
  await render("A");
  const showPopover = trackModelPopover();
  const input = form().querySelector("textarea")!;
  await act(async () => {
    editTextarea(input, "/reasoning");
    form().requestSubmit();
  });
  expect(input.value).toBe("/reasoning");
  expect(document.querySelector(".app-notifications")?.textContent).toContain(
    "当前模型没有可调整的推理档位。",
  );
  expect(showPopover).not.toHaveBeenCalled();
  await act(async () => editTextarea(input, " /MODEL "));
  await click(form().querySelector<HTMLButtonElement>('button[aria-label="选择模型"]')!);
  expect(showPopover).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
  expect(request.submitMessage).not.toHaveBeenCalled();
});

test("shares only discovery; changing popover settings never sends and each submit snapshots its own options", async () => {
  const held = Promise.withResolvers<ComposerModel[]>();
  request.listComposerModels.mockReturnValue(held.promise);
  await render("A");
  expect(request.listComposerModels).toHaveBeenCalledTimes(1);
  await openSettings();
  await openSettings(true);
  expect(request.listComposerModels).toHaveBeenCalledTimes(1);
  expect(request.listComposerModels.mock.calls[0]?.[0]).toEqual({
    workspacePath: "A",
    startup: true,
  });
  await act(async () => held.resolve(catalog));
  await openSettings();
  expect(selectedModel()).toBe("模型二");
  expect(effort()).toBeNull();
  await chooseModel("模型一");
  const scale = effort()!;
  expect([scale.min, scale.value, scale.max]).toEqual(["0", "1", "3"]);
  expect(panel().querySelectorAll(".composer-model-ticks > span")).toHaveLength(4);
  await chooseEffort(scale, 2);
  expect(scale.getAttribute("aria-valuetext")).toBe("最高");
  await chooseEffort(scale, 3);
  expect(scale.getAttribute("aria-valuetext")).toBe("Ultra");
  await chooseEffort(scale, 0);
  await openSettings(true);
  expect(selectedModel(true)).toBe("模型二");
  await chooseModel("模型一", true);
  await chooseModel("模型二", true);
  expect(effort(true)).toBeNull();
  expect(panel(true).querySelector(".composer-model-current")?.textContent).toBe("由引擎决定");
  const limitedEffort = panel(true).querySelector<HTMLButtonElement>(
    '[aria-label="推理强度"] button',
  )!;
  expect(limitedEffort.textContent).toBe("中");
  expect(limitedEffort.getAttribute("aria-pressed")).toBe("false");
  await click(limitedEffort);
  expect(limitedEffort.getAttribute("aria-pressed")).toBe("true");
  expect(panel(true).querySelector(".composer-model-current")?.textContent).toBe("中");
  expect(panel(true).textContent).not.toMatch(/跟随[会对]话|清除推理强度覆盖/);
  expect(request.submitMessage).not.toHaveBeenCalled();
  expect(request.sendSideChat).not.toHaveBeenCalled();
  await send(true);
  expect(request.sendSideChat.mock.calls[0]?.[0]).toEqual({
    requestId: expect.any(String),
    workspacePath: "A",
    text: "问题",
    options: { model: "two", effort: "medium" },
  });
  await openSettings(true);
  await click(
    panel(true).querySelector<HTMLButtonElement>('button[aria-label="重置模型和推理强度"]')!,
  );
  await send(true);
  expect(request.sendSideChat.mock.calls[1]?.[0]).toEqual({
    workspacePath: "A",
    text: "问题",
    requestId: expect.any(String),
  });
  await send();
  expect(request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "A",
    requestId: expect.any(String),
    text: "问题",
    options: { model: "one", effort: "low" },
  });
});

test.each(["error", "empty"])(
  "%s discovery does not gate sends; retry restores choices without sending",
  async (mode) => {
    if (mode === "error") request.listComposerModels.mockRejectedValueOnce(new Error("busy"));
    else request.listComposerModels.mockResolvedValueOnce([]);
    request.listComposerModels.mockResolvedValueOnce(catalog);
    await render("A");
    const modelAlert = () => document.querySelector(".app-notifications")?.textContent ?? "";
    expect(modelAlert()).not.toContain("消息仍可发送");
    await openSettings();
    expect(trigger().textContent).toBe("默认模型");
    if (mode === "error") {
      expect(modelAlert()).toContain("未能读取模型，消息仍可发送");
      expect(form().textContent).not.toContain("消息仍可发送");
    } else expect(form().textContent).toContain("消息仍可发送");
    await send(true);
    expect(request.sendSideChat.mock.calls[0]?.[0]).toEqual({
      workspacePath: "A",
      text: "问题",
      requestId: expect.any(String),
    });
    await click(panel().querySelector<HTMLButtonElement>(".composer-model-retry")!);
    expect(document.activeElement).toBe(modelEntry());
    expect(modelChoices().map((button) => button.textContent)).toEqual(["模型一", "模型二"]);
    expect(selectedModel()).toBe("模型二");
    expect(request.listComposerModels).toHaveBeenCalledTimes(2);
    expect(request.submitMessage).not.toHaveBeenCalled();
    await send();
    expect(request.submitMessage.mock.calls[0]?.[0]).not.toHaveProperty("options");
  },
);

test("moving between projects preserves one catalog even when startup discovery is pending", async () => {
  const late = Promise.withResolvers<ComposerModel[]>();
  request.listComposerModels.mockReturnValueOnce(late.promise);
  await render("A");
  await openSettings();
  await render("B");
  expect(modelChoices()).toEqual([]);
  await act(async () => late.resolve([catalog[0]]));
  expect(modelChoices().map((button) => button.textContent)).toEqual(["模型一"]);
  await render("A");
  await openSettings();
  expect(request.listComposerModels.mock.calls.map(([{ workspacePath }]) => workspacePath)).toEqual(
    ["A"],
  );
  expect(modelChoices().map((button) => button.textContent)).toEqual(["模型一"]);
  expect(selectedModel(true)).toBeUndefined();
});

test("restored model and effort appear before opening the picker; inheriting sends no overrides", async () => {
  request.getConversationHistory.mockResolvedValueOnce({
    turns: [],
    modelDisplay: { model: "fixture-reasoner", effort: "high" },
  });
  await render("A");
  expect(trigger().textContent).toBe("fixture-reasoner高");
  expect(request.listComposerModels).toHaveBeenCalledTimes(1);
  await send();
  expect(request.submitMessage.mock.calls[0]?.[0]).not.toHaveProperty("options");
  await render("B");
  expect(trigger().textContent).not.toContain("fixture-reasoner");
});

test("a restored Pro receipt and its catalog entry show the same name and effort without overriding the turn", async () => {
  request.getConversationHistory.mockResolvedValueOnce({
    turns: [],
    modelDisplay: { model: "gpt-6.2-pro", effort: "high" },
  });
  request.listComposerModels.mockResolvedValueOnce([
    {
      id: "gpt-6.2-pro",
      label: "GPT-6.2 Pro",
      efforts: ["low", "high"],
      defaultEffort: "low",
      isDefault: true,
    },
  ]);
  await render("A");
  expect(trigger().textContent).toBe("6.2 Pro高");
  await openSettings();
  expect(trigger().textContent).toBe("6.2 Pro高");
  expect(effort()?.value).toBe("1");
  expect(effort()?.getAttribute("aria-valuetext")).toBe("高");
  expect(selectedModel()).toBe("6.2 Pro");
  await send();
  expect(request.submitMessage.mock.calls[0]?.[0]).not.toHaveProperty("options");
});

test("blank chat shows project configuration rather than the catalog default, without selecting an override", async () => {
  request.listComposerModels.mockResolvedValue({
    models: catalog,
    configured: { model: "one", effort: "high" },
  });
  await act(async () => {
    void modelCatalog.preload("A");
    root.render(
      <ComposerModelCatalogContext.Provider value={modelCatalog}>
        <Chat workspacePath="A" projectHome />
      </ComposerModelCatalogContext.Provider>,
    );
  });
  expect(trigger().textContent).toBe("模型一高");
  expect(selectedModel()).toBe("模型一");
  await send();
  expect(request.submitMessage.mock.calls[0]?.[0]).not.toHaveProperty("options");
});

test("side chat shows configured defaults before sending and its own receipt after sending without rewriting overrides", async () => {
  request.listComposerModels.mockResolvedValue({
    models: catalog,
    configured: { model: "one", effort: "high" },
  });
  request.sendSideChat.mockResolvedValue({
    text: "ok",
    modelDisplay: { model: "two", effort: "medium" },
  });
  await render("A");
  expect(trigger(true).textContent).toBe("模型一高");
  await send(true);
  expect(trigger(true).textContent).toBe("模型二中");
  expect(request.sendSideChat.mock.calls[0]?.[0]).not.toHaveProperty("options");
});

test("missing receipts display the project default without changing restored turns", async () => {
  request.listComposerModels.mockResolvedValue({
    models: catalog,
    configured: { model: "one", effort: "low" },
  });
  await render("A");
  expect(trigger().textContent).toBe("模型一低");
  await send(true);
  expect(trigger(true).textContent).toBe("模型一低");
  await send();
  expect(request.submitMessage.mock.calls[0]?.[0]).not.toHaveProperty("options");
});

test("a new chat sends the first visible model when the provider declares no default", async () => {
  request.listComposerModels.mockResolvedValue({ models: [catalog[0]] });
  await act(async () => {
    void modelCatalog.preload("A");
    root.render(
      <ComposerModelCatalogContext.Provider value={modelCatalog}>
        <Chat workspacePath="A" projectHome />
      </ComposerModelCatalogContext.Provider>,
    );
  });
  expect(trigger().textContent).toBe("模型一高");
  await send();
  expect(request.submitMessage.mock.calls[0]?.[0].options).toEqual({ model: "one" });
});
