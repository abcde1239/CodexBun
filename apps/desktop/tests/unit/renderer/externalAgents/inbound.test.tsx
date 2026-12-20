// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { InboundAgentSettings } from "@renderer/features/externalAgents/InboundAgentSettings";
import type { InboundAction, InboundStatus } from "@shared/conversation/externalAgents";

const request = vi.hoisted(() => ({
  inboundAgent: vi.fn<(req: InboundAction) => Promise<InboundStatus>>(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));

let container: HTMLDivElement;
let root: Root;
const local = "127.0.0.1:12345";
const defaultPeer = { id: "default", name: "临时调用方" };
const reviewer = { id: "peer-2", name: "审核器" };
const working = { id: "live", state: "working" as const, startedAt: 1, peerId: reviewer.id };
const interrupted = { id: "historical", state: "interrupted" as const, startedAt: 0 };
const actions = () => request.inboundAgent.mock.calls.map(([action]) => action);
const toggle = (label: string) =>
  container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const button = (label: string, scope: ParentNode = container) =>
  [...scope.querySelectorAll("button")].find((entry) => entry.textContent === label)!;
const render = (path = "project") =>
  act(async () => root.render(<InboundAgentSettings workspacePath={path} />));
const click = (element: HTMLElement) => act(async () => element.click());
const section = (title: string) =>
  [...container.querySelectorAll("details")].find((entry) =>
    entry.querySelector("summary")?.textContent?.includes(title),
  )!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  request.inboundAgent.mockReset().mockResolvedValue({});
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("attaches without starting; an ordinary listener starts only by choice and detaches on exit", async () => {
  request.inboundAgent.mockResolvedValueOnce({}).mockResolvedValueOnce({
    address: local,
    rows: [working, { id: "prev", state: "timeout", startedAt: 0 }],
  });
  await render();
  const session = actions()[0]?.session;
  expect(actions()).toEqual([{ action: "attach", session, workspacePath: "project" }]);
  expect(toggle("接收本机任务").checked).toBe(false);
  expect(toggle("后台接收").checked).toBe(false);
  expect(toggle("多轮会话").checked).toBe(false);
  await click(toggle("接收本机任务"));
  expect(actions().at(-1)).toEqual({
    action: "start",
    session,
    workspacePath: "project",
    background: false,
    multiTurn: false,
  });
  const current = section("本次任务");
  await click(current.querySelector("summary")!);
  expect(current.textContent).toContain("执行中");
  expect(current.textContent).toContain("已超时");
  await click(button("取消任务", current));
  expect(actions().at(-1)).toEqual({ action: "cancel", session, id: working.id });
  await act(async () => root.render(null));
  expect(actions().at(-1)).toEqual({ action: "detach", session });
});

test("opts in to background and multi-turn, then reattaches without starting a second listener", async () => {
  const running = { address: local, background: true, multiTurn: true, peers: [defaultPeer] };
  request.inboundAgent
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce({});
  await render();
  expect(container.textContent).toContain("每条请求仍需批准");
  await click(toggle("后台接收"));
  await click(toggle("多轮会话"));
  const first = actions()[0].session;
  expect(actions()).toHaveLength(1);
  await click(toggle("接收本机任务"));
  expect(actions().at(-1)).toEqual({
    action: "start",
    session: first,
    workspacePath: "project",
    background: true,
    multiTurn: true,
  });
  expect(container.textContent).toContain("关闭窗口或收起到托盘时停止");
  expect(toggle("后台接收").disabled).toBe(true);
  await act(async () => root.render(null));
  expect(actions().at(-1)).toEqual({ action: "detach", session: first });
  await render();
  const second = actions().at(-1)!.session;
  expect(second).not.toBe(first);
  expect(actions().at(-1)).toEqual({ action: "attach", session: second, workspacePath: "project" });
  expect(toggle("接收本机任务").checked).toBe(true);
  expect(toggle("多轮会话").checked).toBe(true);
  await click(toggle("接收本机任务"));
  expect(actions().at(-1)).toEqual({ action: "stop", session: second });
  expect(toggle("后台接收").checked).toBe(false);
});

test("copies, grants and revokes peers by ID; history is separate and read-only", async () => {
  const running = { address: local, history: [interrupted], rows: [working] };
  // Start with the server off to verify that history is visible without an address.
  request.inboundAgent
    .mockResolvedValueOnce({ history: [interrupted] })
    .mockResolvedValueOnce({ ...running, peers: [defaultPeer] })
    .mockResolvedValueOnce({ ...running, peers: [defaultPeer, reviewer] })
    .mockResolvedValueOnce({ ...running, peers: [defaultPeer, reviewer] })
    .mockResolvedValueOnce({ ...running, peers: [reviewer] })
    .mockResolvedValue({ history: [interrupted] });
  await render();
  const history = section("历史任务");
  await click(history.querySelector("summary")!);
  expect(history.textContent).toContain("已中断");
  expect(history.querySelector("button")).toBeNull();
  await click(toggle("接收本机任务"));
  const session = actions()[0].session;
  expect(button("添加授权").disabled).toBe(true);
  const name = container.querySelector<HTMLInputElement>('input[name="peerName"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      name,
      " 审核器 ",
    );
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("添加授权"));
  expect(actions().at(-1)).toEqual({ action: "grant", session, name: reviewer.name });
  expect(name.value).toBe("");
  expect(section("本次任务").textContent).toContain(reviewer.name);
  await click(container.querySelector<HTMLButtonElement>('[aria-label="复制审核器的令牌"]')!);
  expect(actions().at(-1)).toEqual({ action: "copyPeer", session, id: reviewer.id });
  expect(container.querySelector('[role="status"]')?.textContent).toContain("审核器");
  await click(container.querySelector<HTMLButtonElement>('[aria-label="撤销临时调用方的授权"]')!);
  expect(actions().at(-1)).toEqual({ action: "revoke", session, id: defaultPeer.id });
  expect(container.querySelector('[aria-label="复制临时调用方的令牌"]')).toBeNull();
  await click(toggle("接收本机任务"));
  expect(section("历史任务").textContent).toContain("已中断");
  expect(section("本次任务")).toBeUndefined();
});

test("an interrupted observer rechecks the same session without restarting it", async () => {
  vi.useFakeTimers();
  request.inboundAgent
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ address: local, rows: [working] })
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ address: local, rows: [{ ...working, state: "completed" }] });
  await render();
  await click(toggle("接收本机任务"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1300);
  });
  expect(container.textContent).toContain("上次状态");
  expect(button("取消任务").disabled).toBe(true);
  await click(button("重新核对"));
  expect(container.textContent).toContain("已完成");
  expect(actions().map((entry) => entry.action)).toEqual(["attach", "start", "status", "status"]);
  expect(new Set(actions().map((entry) => entry.session)).size).toBe(1);
});

test("switching projects detaches the old session and ignores its late attach response", async () => {
  let resolveOld!: (status: InboundStatus) => void;
  request.inboundAgent.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
  );
  await render("old");
  expect(toggle("接收本机任务").disabled).toBe(true);
  await render("new");
  const [{ session: oldSession }, , { session: newSession }] = actions();
  expect(newSession).not.toBe(oldSession);
  expect(actions()).toEqual([
    { session: oldSession, action: "attach", workspacePath: "old" },
    { session: oldSession, action: "detach" },
    { session: newSession, action: "attach", workspacePath: "new" },
  ]);
  await act(async () => resolveOld({ address: local, history: [interrupted] }));
  expect(toggle("接收本机任务").checked).toBe(false);
  expect(toggle("接收本机任务").disabled).toBe(false);
  expect(container.textContent).not.toContain(local);
  expect(container.textContent).not.toContain("已中断");
});
