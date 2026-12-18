// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Home } from "@renderer/features/home/components/Home";
import { ComposerModelCatalogContext } from "@renderer/features/composer/hooks/useComposerModels";
import { createComposerModelCatalog } from "@renderer/features/composer/state/composerModelCatalog";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation";
import { editTextarea } from "../../../support/editTextarea";

const rpc = vi.hoisted(() => ({
  request: {
    getConversationHistory: vi.fn(),
    getMainChatPermissionModes: vi.fn(),
    listRecoveredQueue: vi.fn(),
    listComposerModels: vi.fn(),
    submitMessage: vi.fn(),
  },
  subscribers: new Set<(message: DesktopConversationEvent) => void>(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request: rpc.request }),
  subscribeConversation: (listener: (message: DesktopConversationEvent) => void) => {
    rpc.subscribers.add(listener);
    return () => rpc.subscribers.delete(listener);
  },
}));

let workspace: { path: string; name: string };
let fixtureNumber = 0;
let catalog: ReturnType<typeof createComposerModelCatalog>;
const threadId = "11111111-2222-3333-4444-555555555555";
const startedAtMs = 1_790_000_000_000;
function prior(turnId: string, editable = true): RestoredTurn & { editablePrompt?: true } {
  return {
    threadId,
    turnId,
    prompt: "旧问题 " + turnId,
    status: "completed",
    ...(editable ? { editablePrompt: true } : {}),
    ...(turnId === "first" ? { startedAtMs } : {}),
    events: [{ type: "message", threadId, turnId, text: "旧回答 " + turnId }],
  };
}
const turns = [prior("first"), prior("later", false)];
const history = (rows = turns) => ({ threadId, turns: rows });
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  workspace = { path: `project-${++fixtureNumber}`, name: "项目甲" };
  catalog = createComposerModelCatalog();
  rpc.request.getConversationHistory.mockResolvedValue(history());
  rpc.request.getMainChatPermissionModes.mockResolvedValue(["read-only", "request-approval"]);
  rpc.request.listRecoveredQueue.mockResolvedValue([]);
  rpc.request.listComposerModels.mockResolvedValue([
    { id: "chosen", label: "测试模型", efforts: ["medium"], defaultEffort: "medium" },
  ]);
  rpc.request.submitMessage.mockImplementation(async ({ requestId }) => ({ requestId }));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const noop = () => {};
const no = async () => false;
const render = () =>
  act(async () => {
    await catalog.preload(workspace.path);
    root.render(
      <ComposerModelCatalogContext.Provider value={catalog}>
        <Home
          workspace={workspace}
          desktop
          selecting={false}
          switching={false}
          loading={false}
          busy={false}
          selectionVersion={0}
          error=""
          navigationLock=""
          navigationError=""
          projectsError=""
          projectsLoaded
          registeredProjectCount={1}
          projects={[workspace]}
          navigation={{ activeThreadId: threadId, threads: [] }}
          choose={no}
          chooseForNewChat={no}
          refresh={async () => {}}
          setNavigationLock={noop}
          projectNavigationLock=""
          setProjectNavigationLock={noop}
          refreshProjects={async () => {}}
          onOpenProject={noop}
          onActivate={no}
          activate={no}
        />
      </ComposerModelCatalogContext.Provider>,
    );
  });
const click = (element: HTMLElement) => act(async () => element.click());
function find<T extends HTMLElement>(selector: string) {
  const element = container.querySelector<T>(selector);
  if (!element) throw new Error("Missing " + selector);
  return element;
}
const editTrigger = () => find<HTMLButtonElement>('button[aria-label="编辑消息"]');
const editor = () => find<HTMLFormElement>(".chat-user-editor");
const composer = () => find<HTMLTextAreaElement>(".chat-composer textarea");
const edit = (node: HTMLTextAreaElement, value: string) =>
  act(async () => editTextarea(node, value));
async function sendEdit(value: string, duplicate = false) {
  await click(editTrigger());
  await edit(editor().querySelector("textarea")!, value);
  await act(async () => {
    editor().requestSubmit();
    if (duplicate) editor().requestSubmit();
  });
}
async function emit(
  event: DesktopConversationEvent["event"],
  override?: Partial<DesktopConversationEvent>,
) {
  const request = rpc.request.submitMessage.mock.lastCall![0];
  await act(async () => {
    for (const receive of rpc.subscribers)
      receive({ workspacePath: workspace.path, requestId: request.requestId, event, ...override });
  });
}
async function selectModel() {
  await act(async () => {
    const trigger = find<HTMLButtonElement>(".composer-model-trigger");
    const panel = document.getElementById(trigger.getAttribute("popovertarget")!)!;
    panel.dispatchEvent(
      Object.assign(new Event("beforetoggle"), { oldState: "closed", newState: "open" }),
    );
    panel.querySelector<HTMLButtonElement>(".composer-model-entry")!.click();
  });
  await click(find<HTMLButtonElement>(".composer-model-choice"));
}

test("submits one identified edit with the selected model and permission, after explicit rollback replaces only the confirmed suffix", async () => {
  await render();
  expect(container.querySelectorAll('button[aria-label="编辑消息"]')).toHaveLength(1);
  expect(container.querySelectorAll("time")).toHaveLength(1);
  await selectModel();
  await edit(composer(), "原输入框草稿");
  await sendEdit("替换问题", true);
  expect(rpc.request.submitMessage).toHaveBeenCalledExactlyOnceWith({
    workspacePath: workspace.path,
    expectedThreadId: threadId,
    requestId: expect.any(String),
    text: "替换问题",
    permissionMode: "request-approval",
    editFrom: { turnId: "first", expectedLastTurnId: "later", originalText: "旧问题 first" },
    options: { model: "chosen", effort: "medium" },
  });
  expect(container.textContent).toContain("旧回答 later");
  expect(composer().value).toBe("原输入框草稿");
  await emit({ type: "editRolledBack", threadId, turnId: "first" }, { requestId: "another" });
  await emit({ type: "editRolledBack", threadId, turnId: "later" });
  expect(container.textContent).toContain("旧回答 later");
  await emit({ type: "editRolledBack", threadId, turnId: "first" });
  expect(container.textContent).not.toContain("旧回答 later");
  expect(container.textContent).toContain("替换问题");
  await emit({ type: "turn", threadId, turnId: "replacement", startedAtMs });
  expect(container.querySelectorAll("time")).toHaveLength(1);
  await emit({ type: "completed", threadId, turnId: "replacement" });
  expect(composer().value).toBe("原输入框草稿");
  expect(container.querySelector(".composer-model-trigger")?.textContent).toContain("测试模型");
});

test("a committed rollback followed by failed restart refreshes without replay and leaves recoverable replacement text", async () => {
  await render();
  await edit(composer(), "独立草稿");
  await sendEdit("修改内容");
  await emit({ type: "editRolledBack", threadId, turnId: "first" });
  const refreshed = Promise.withResolvers<ReturnType<typeof history>>();
  rpc.request.getConversationHistory.mockReturnValueOnce(refreshed.promise);
  await emit({ type: "error", message: "替换发送失败" });
  expect(container.textContent).toContain("已回滚对话记录");
  expect(container.querySelector(".chat-error details pre")?.textContent).toBe("修改内容");
  expect(container.textContent).not.toContain("旧回答 later");
  expect(rpc.request.getConversationHistory).toHaveBeenCalledTimes(2);
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
  await act(async () => refreshed.resolve(history([])));
  expect(composer().value).toBe("独立草稿");
  expect(container.querySelectorAll('button[aria-label="编辑消息"]')).toHaveLength(0);
  await act(async () => root.render(null));
  rpc.request.getConversationHistory.mockResolvedValue(history([]));
  await render();
  expect(container.textContent).not.toContain("旧问题 first");
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
});

test("a rejection without rollback keeps the original suffix until authoritative history arrives", async () => {
  await render();
  const fresh = Promise.withResolvers<ReturnType<typeof history>>();
  rpc.request.getConversationHistory.mockReturnValueOnce(fresh.promise);
  rpc.request.submitMessage.mockRejectedValueOnce(new Error("会话回合已变化"));
  await sendEdit("等待核对");
  expect(container.textContent).toContain("旧回答 later");
  expect(container.textContent).toContain("未确认编辑结果");
  expect(container.querySelector(".chat-error details pre")?.textContent).toBe("等待核对");
  await act(async () => fresh.resolve(history()));
  expect(container.textContent).toContain("旧回答 later");
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
});

test("changes model and permission during a reply and applies both to the next send", async () => {
  localStorage.setItem("codexBun.permissions.showReadOnly", "on");
  await render();
  await edit(composer(), "第一条");
  await act(async () => composer().form!.requestSubmit());
  await emit({ type: "turn", threadId, turnId: "running" });
  const first = rpc.request.submitMessage.mock.lastCall![0];
  expect(first.permissionMode).toBe("request-approval");
  expect(find<HTMLButtonElement>(".composer-model-trigger").disabled).toBe(false);
  expect(find<HTMLButtonElement>(".composer-permission-trigger").disabled).toBe(false);
  await selectModel();
  await click(find<HTMLButtonElement>(".composer-permission-read-only"));
  expect(find(".composer-permission-trigger").textContent).toContain("只读");
  expect(rpc.request.submitMessage).toHaveBeenCalledTimes(1);
  expect(first.options).toBeUndefined();
  await emit({ type: "completed", threadId, turnId: "running" });
  await edit(composer(), "第二条");
  await act(async () => composer().form!.requestSubmit());
  expect(rpc.request.submitMessage.mock.lastCall![0]).toMatchObject({
    text: "第二条",
    options: { model: "chosen", effort: "medium" },
  });
  expect(rpc.request.submitMessage.mock.lastCall![0].permissionMode).toBeUndefined();
});

test("a failed local submission does not hide earlier edits or change the engine rollback target", async () => {
  await render();
  await edit(composer(), "新问题");
  await act(async () => composer().form!.requestSubmit());
  await emit({ type: "error", message: "连接中断" });
  expect(container.querySelectorAll('button[aria-label="编辑消息"]')).toHaveLength(2);
  await sendEdit("修改早前的问题");
  expect(rpc.request.submitMessage.mock.lastCall![0]).toMatchObject({
    editFrom: { turnId: "first", expectedLastTurnId: "later" },
  });
});
