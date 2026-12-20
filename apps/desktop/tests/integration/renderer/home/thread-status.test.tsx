// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Composer } from "@renderer/features/composer/components/Composer";
import { ProjectWorkbench } from "@renderer/features/home/components/ProjectWorkbench";
import type { ChatState } from "@renderer/features/threads/state/chatState";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { AccountQuota } from "@shared/app/usageStats";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";

vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: vi.fn(async () => {
    throw new Error("No RPC in this fixture");
  }),
}));

const threadId = "019aaa00-0000-7000-8000-000000000001";
const otherThreadId = "019aaa00-0000-7000-8000-000000000002";
const workspace = { name: "Local chat", path: "local-chat:test", kind: "projectless" } as const;
const onSend = vi.fn();
const onEdit = vi.fn();
const modal = HTMLDialogElement.prototype;
let renderer: ReturnType<typeof createRendererRoot>;

beforeEach(() => {
  renderer = createRendererRoot();
  vi.mocked(getDesktopRpc).mockReset();
  onSend.mockClear();
  onEdit.mockClear();
  Object.defineProperties(modal, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
});

afterEach(async () => {
  await removeRendererRoot(renderer.root, renderer.container);
  Reflect.deleteProperty(modal, "showModal");
  Reflect.deleteProperty(modal, "close");
  vi.unstubAllGlobals();
});

function turn(id: string, model: string): ChatState["turns"][number] {
  return {
    threadId: id,
    turnId: `turn:${id}`,
    requestId: `request:${id}`,
    prompt: "Fixture",
    status: "completed",
    modelDisplay: { model },
    items: [],
    approvals: [],
    closedApprovalKeys: [],
  };
}

const render = (
  activeThreadId: string | null,
  turns: ChatState["turns"] = [],
  overrides: Partial<ComponentProps<typeof ProjectWorkbench>> = {},
  pending = false,
) =>
  act(async () => {
    renderer.root.render(
      <ProjectWorkbench
        workspace={workspace}
        threadActions={null}
        notice={null}
        navigationLock=""
        projectSelectionPending={false}
        onProjectNavigationLock={() => {}}
        busy={false}
        selectionVersion={0}
        activeThreadId={activeThreadId}
        onActivate={async () => false}
        {...overrides}
      >
        {(threadSummary, _, slashActions) => (
          <>
            {threadSummary?.(turns)}
            <Composer
              workspacePath={workspace.path}
              draft="/status"
              pending={pending}
              disabled={false}
              stopping={false}
              slashActions={slashActions}
              onEdit={onEdit}
              onSend={onSend}
            />
          </>
        )}
      </ProjectWorkbench>,
    );
  });

const dialog = () => renderer.container.querySelector<HTMLDialogElement>("dialog[open]");
const button = (label: string) =>
  Array.from(dialog()?.querySelectorAll("button") ?? []).find((node) => node.textContent === label);
const press = (label: string) => act(async () => button(label)!.click());
const quotaRpc = (getAccountQuota: () => Promise<AccountQuota>) =>
  ({ request: { getAccountQuota } }) as unknown as Awaited<ReturnType<typeof getDesktopRpc>>;
const submit = () =>
  act(async () => {
    renderer.container.querySelector<HTMLFormElement>("form.composer")!.requestSubmit();
  });

test("/status executes locally and shows only the current thread's confirmed information", async () => {
  await render(threadId, [turn(threadId, "confirmed-model"), turn(otherThreadId, "foreign-model")]);
  vi.mocked(getDesktopRpc).mockClear();
  const editor = renderer.container.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  await act(async () => editor.focus());
  await submit();
  expect(dialog()?.textContent).toContain(threadId);
  expect(dialog()?.textContent).toContain("confirmed-model");
  expect(dialog()?.textContent).not.toContain("foreign-model");
  expect(dialog()?.querySelector("bdi")?.style.userSelect).toBe("text");
  expect(document.activeElement).toBe(button("关闭"));
  expect(dialog()?.textContent).not.toContain("%");
  expect(onEdit).toHaveBeenCalledWith("");
  expect(onSend).not.toHaveBeenCalled();
  expect(getDesktopRpc).not.toHaveBeenCalled();

  await act(async () => {
    dialog()?.dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(editor);
});

test("standalone /status neither opens nor submits while a turn is pending", async () => {
  await render(threadId, [], {}, true);
  await submit();
  expect(dialog()).toBeNull();
  expect(onEdit).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});

test("a route change closes status and a blank thread keeps /status local without inventing an ID", async () => {
  await render(threadId, [turn(threadId, "old-model")]);
  await submit();
  expect(dialog()?.textContent).toContain(threadId);
  await render(otherThreadId, [], { selectionVersion: 1 });
  expect(dialog()).toBeNull();
  await submit();
  expect(dialog()?.textContent).toContain(otherThreadId);
  expect(dialog()?.textContent).not.toContain("old-model");

  await render(null, [], { selectionVersion: 2 });
  await submit();
  expect(dialog()?.textContent).toContain("尚未创建会话");
  expect(dialog()?.textContent).not.toContain(otherThreadId);
  expect(onSend).not.toHaveBeenCalled();
});

test("account quota only reads on request and displays the actual remaining windows", async () => {
  await render(threadId);
  const pending = Promise.withResolvers<AccountQuota>();
  const read = vi.fn(() => pending.promise);
  vi.mocked(getDesktopRpc).mockClear().mockResolvedValue(quotaRpc(read));
  await submit();
  expect(getDesktopRpc).not.toHaveBeenCalled();
  expect(dialog()?.textContent).not.toContain("按需查询");

  const lookup = button("查询额度");
  await act(async () => lookup?.focus());
  await press("查询额度");
  expect(document.activeElement).toBe(lookup);
  expect(read).toHaveBeenCalledWith({ workspacePath: workspace.path }, { maxRequestTime: 20000 });
  expect(button("查询额度")?.getAttribute("aria-disabled")).toBe("true");
  expect(dialog()?.querySelector("[role=status] .thread-status-sr-only")?.textContent).toContain(
    "正在查询账户额度",
  );
  await press("查询额度");
  expect(read).toHaveBeenCalledTimes(1);

  await act(async () => {
    pending.resolve({
      status: "ready",
      windows: [{ remaining: 0, minutes: 300 }, { remaining: 83 }],
      credits: "12.50",
      blocked: true,
    });
  });
  expect(document.activeElement).toBe(button("刷新额度"));
  expect(dialog()?.textContent).not.toContain("本次查询结果");
  expect(dialog()?.textContent).toContain("5 小时");
  expect(dialog()?.textContent).toContain("0%");
  expect(dialog()?.textContent).toContain("83%");
  expect(dialog()?.textContent).toContain("12.50");
  expect(dialog()?.textContent).toContain("当前账户已受用量限制");
  expect(dialog()?.querySelectorAll("progress")).toHaveLength(2);
  expect(dialog()?.querySelector("time")).toBeNull();
});

test("a failed refresh drops the previous snapshot, hides RPC errors, and allows retry", async () => {
  await render(threadId);
  const read = vi
    .fn<() => Promise<AccountQuota>>()
    .mockResolvedValueOnce({ status: "ready", windows: [{ remaining: 40 }], blocked: false })
    .mockRejectedValueOnce(new Error("private RPC diagnostic"))
    .mockResolvedValueOnce({ status: "signed-out" });
  vi.mocked(getDesktopRpc).mockResolvedValue(quotaRpc(read));

  await submit();
  await press("查询额度");
  expect(dialog()?.textContent).toContain("40%");
  await press("刷新额度");
  expect(dialog()?.textContent).not.toContain("40%");
  expect(dialog()?.textContent).not.toContain("private RPC diagnostic");
  expect(dialog()?.textContent).toContain("暂时无法读取账户额度");
  await press("重试");
  expect(dialog()?.textContent).toContain("登录 ChatGPT 后查看额度");
  expect(read).toHaveBeenCalledTimes(3);
});

test("navigation drops an in-flight quota result and does not carry it to the next dialog", async () => {
  await render(threadId);
  const pending = Promise.withResolvers<AccountQuota>();
  const read = vi.fn(() => pending.promise);
  vi.mocked(getDesktopRpc).mockResolvedValue(quotaRpc(read));
  await submit();
  await press("查询额度");
  expect(read).toHaveBeenCalledTimes(1);

  await render(otherThreadId, [], { selectionVersion: 1 });
  expect(dialog()).toBeNull();
  await submit();
  await act(async () => {
    pending.resolve({ status: "ready", windows: [{ remaining: 27 }], blocked: false });
  });
  expect(dialog()?.textContent).toContain(otherThreadId);
  expect(dialog()?.textContent).not.toContain("27%");
  expect(button("查询额度")).toBeDefined();
  expect(read).toHaveBeenCalledTimes(1);
});

test("closing status before the RPC connects prevents the read and returns focus", async () => {
  await render(threadId);
  const connection = Promise.withResolvers<Awaited<ReturnType<typeof getDesktopRpc>>>();
  const read = vi.fn<() => Promise<AccountQuota>>();
  vi.mocked(getDesktopRpc).mockReturnValue(connection.promise);
  await submit();
  await press("查询额度");
  await press("关闭");
  await act(async () => connection.resolve(quotaRpc(read)));
  expect(read).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(renderer.container.querySelector(".composer textarea"));
});

test("context usage comes only from the most recent turn belonging to the current thread", async () => {
  const confirmed = {
    ...turn(threadId, "confirmed-model"),
    contextUsage: { used: 12345, window: 100000 },
  };
  const foreign = {
    ...turn(otherThreadId, "foreign-model"),
    contextUsage: { used: 76543, window: 200000 },
  };
  await render(threadId, [confirmed, foreign]);
  await submit();
  expect(dialog()?.textContent).toContain("最近一次上下文用量");
  expect(dialog()?.textContent).toContain("12,345 / 100,000");
  expect(dialog()?.textContent).not.toContain("76,543");
  await render(threadId, [
    confirmed,
    foreign,
    { ...turn(threadId, "confirmed-model"), turnId: "newer-turn" },
  ]);
  expect(dialog()?.textContent).not.toContain("最近一次上下文用量");
  expect(dialog()?.textContent).not.toContain("12,345");
  await press("关闭");
});
