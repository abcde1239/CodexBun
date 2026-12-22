import { runInNewContext } from "node:vm";
import { readComputerStepOutcome } from "@shared/computer/computerStepOutcome.ts";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { DesktopToolError, type DesktopToolRequest } from "@host/platform/toolContract.ts";
import type { ExtensionRelay } from "@host/tools/browser/extension/relay.ts";
import { MissingExecutionContext } from "@host/tools/browser/cdp.ts";
import { createDesktopToolTurn } from "@host/codex/turns/desktopToolProtocol.ts";
import { createComputerApprovalGate } from "@host/workspace/turns/computerApprovalGate.ts";
import type { AuthorizeComputerAction } from "@host/tools/computer/windowRequest.ts";
import { createComputerTurn } from "@host/workspace/turns/computerTurn.ts";
import { parseBrowserArguments } from "@host/tools/browser/protocol.ts";

const tabId = "A".repeat(32);
const origin = "https://fixture.example";
const pipe = vi.hoisted(() => ({ open: vi.fn(), send: vi.fn(), close: vi.fn() }));
vi.mock("@host/tools/browser/cdp.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/tools/browser/cdp.ts")>()),
  openPipe: pipe.open,
}));
let url: string;
let windowId: number;
let windowState: string;
let loaderId: string;
let visible: boolean;
let loseMouseRelease: boolean;
let loseDialogReply: boolean;
let waitFixture: ((expression: string) => boolean) | undefined;
let preparedSource: string | undefined;
let preparedLoader: string | undefined;
const native = vi.hoisted(() => ({ create: vi.fn(), close: vi.fn(), call: vi.fn() }));
vi.mock("@host/tools/computer/nativeSession.ts", () => ({ createNativeSession: native.create }));
let emit: (method: string, params: unknown, session?: string) => void;

beforeEach(() => {
  vi.resetAllMocks();
  url = "about:blank";
  windowId = 2;
  windowState = "normal";
  loaderId = "before";
  visible = true;
  loseMouseRelease = false;
  loseDialogReply = false;
  waitFixture = undefined;
  preparedSource = undefined;
  preparedLoader = undefined;
  native.call.mockResolvedValue({});
  native.create.mockReturnValue({
    close: native.close,
    approvalBinding: vi.fn(),
    discoveryScope: vi.fn(),
    preflight: vi.fn(),
    backgroundWindow: vi.fn(),
    prepare: vi.fn((args: Record<string, unknown>) => args),
    call: native.call,
  });
  pipe.open.mockImplementation((_options, signal: AbortSignal, event) => {
    emit = event;
    const exit = Promise.withResolvers<void>();
    const close = () => {
      pipe.close();
      exit.resolve();
      return exit.promise;
    };
    signal.addEventListener("abort", close, { once: true });
    return { send: pipe.send, exited: exit.promise, close, interruptTab: vi.fn() };
  });
  async function send(
    method: string,
    params: Record<string, unknown>,
    _session?: string,
    onDispatch?: () => void,
  ) {
    onDispatch?.();
    switch (method) {
      case "Target.getTargets":
        return { targetInfos: [{ targetId: tabId, type: "page", url, title: "Fixture" }] };
      case "Target.getTargetInfo":
        return { targetInfo: { targetId: tabId, type: "page", url } };
      case "Target.attachToTarget":
        return { sessionId: "attachment" };
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: tabId, url, loaderId } } };
      case "Browser.getWindowForTarget":
        return { windowId, bounds: { windowState, width: 800, height: 600 } };
      case "Page.navigate":
        url = String(params.url);
        return { frameId: tabId, loaderId };
      case "Page.createIsolatedWorld":
        return { executionContextId: 1 };
      case "Page.handleJavaScriptDialog":
        if (loseDialogReply) throw new DesktopToolError("computer_stopped");
        return {};
      case "Input.dispatchMouseEvent":
        if (loseMouseRelease && params.type === "mouseReleased")
          throw new DesktopToolError("computer_stopped");
        return {};
      case "Runtime.evaluate": {
        const expression = params.expression as string;
        if (expression.startsWith("globalThis.codexbunVisibleElement =")) {
          preparedSource = expression.slice(
            expression.indexOf("(") + 1,
            expression.lastIndexOf(");\n"),
          );
          preparedLoader = loaderId;
        }
        const invocation = expression.match(/globalThis\.codexbunVisibleElement\((.*)\)$/);
        if (invocation && waitFixture) {
          if (!preparedSource || preparedLoader !== loaderId) throw new Error("Stale read context");
          return { result: { value: waitFixture(`(${preparedSource})(${invocation[1]})`) } };
        }
        if (params.expression === "({w: innerWidth, h: innerHeight})")
          return { result: { value: { w: 800, h: 600 } } };
        return {
          result: {
            value:
              params.expression === "document.visibilityState"
                ? visible
                  ? "visible"
                  : "hidden"
                : params.expression === "document.readyState"
                  ? "complete"
                  : waitFixture
                    ? waitFixture(expression)
                    : { title: "page" },
          },
        };
      }
      default:
        return {};
    }
  }
  pipe.send.mockImplementation(send);
});

function fixture(
  confirmHandoff?: (signal: AbortSignal) => Promise<boolean>,
  authorizeAction: AuthorizeComputerAction = async () => {},
  extensionRelay?: ExtensionRelay,
) {
  const authorize = vi.fn(authorizeAction);
  let locked = false;
  let callId = 0;
  const runtime = {
    extensionRelay,
    async exclusive(signal: AbortSignal, work: (signal: AbortSignal) => Promise<void>) {
      if (locked) throw new Error("fixture desktop lock busy");
      locked = true;
      try {
        await work(signal);
      } finally {
        locked = false;
      }
    },
    resolveDriver: vi.fn(async () => {
      throw new Error("native driver must not be opened");
    }),
  };
  const makeTurn = () => {
    const turn = createComputerTurn({
      runtime,
      confirmHandoff,
      direct: (_request, signal, execute) => execute(authorize, signal),
    });
    return {
      close: turn.close,
      step: (request: DesktopToolRequest, signal: AbortSignal) => turn.step(request, signal),
      exec: (
        args: unknown,
        name = "browser_exec",
        signal = new AbortController().signal,
        evidence?: Pick<DesktopToolRequest, "enableDispatchTracking" | "markDispatched">,
      ) =>
        turn.step(
          {
            name,
            arguments: args,
            threadId: "thread",
            turnId: "turn",
            callId: `call-${++callId}`,
            ...evidence,
          },
          signal,
        ),
    };
  };
  return { turn: makeTurn(), makeTurn, authorize };
}
const open = (headed = true) => ({ headed, actions: [{ action: "goto_url", url: origin }] });
const handoff = { actions: [{ action: "handoff", tab_id: tabId }] };
const observe = { actions: [{ action: "page_info", tab_id: tabId }] };
const wait = (timeout_ms = 1000) => ({
  actions: [{ action: "wait_for_element", selector: "#submit", tab_id: tabId, timeout_ms }],
});

function browserProtocol(turn: ReturnType<typeof fixture>["turn"]) {
  const step = vi.fn(turn.step);
  const session = createDesktopToolTurn("thread", new Set(["browser_exec"]), step);
  session.bind("turn");
  const signal = new AbortController().signal;
  return {
    step,
    call: (callId: string, args: unknown) =>
      session.request(
        { threadId: "thread", turnId: "turn", callId, tool: "browser_exec", arguments: args },
        signal,
      ),
    close() {
      session.close();
      turn.close();
    },
  };
}

test("browser protocol: an empty page read does not launch; only a new request can navigate", async () => {
  const { turn, authorize } = fixture();
  const protocol = browserProtocol(turn);
  const info = { actions: [{ action: "page_info" }] };
  try {
    const empty = await protocol.call("empty", info);
    expect(empty).toMatchObject({
      success: false,
      contentItems: [{ text: expect.stringContaining("no selected page") }],
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(pipe.open).not.toHaveBeenCalled();
    expect((await protocol.call("navigate", open())).success).toBe(true);
    expect((await protocol.call("read", info)).success).toBe(true);
    expect(await protocol.call("empty", info)).toEqual(empty);
    expect(protocol.step).toHaveBeenCalledTimes(3);
    expect(pipe.send.mock.calls.filter(([method]) => method === "Page.navigate")).toHaveLength(1);
  } finally {
    protocol.close();
  }
});

test("browser protocol: list_tabs leaves selection empty and select_tab can select without navigation", async () => {
  const { turn, authorize } = fixture();
  const protocol = browserProtocol(turn);
  const call = (id: string, action: object) => protocol.call(id, { actions: [action] });
  try {
    const listed = await call("list", { action: "list_tabs" });
    expect(JSON.parse(listed.contentItems[0].text)).toMatchObject({
      results: [{ value: [{ tab_id: tabId, selected: false }] }],
    });
    authorize.mockClear();
    const stale = await call("stale", { action: "page_info", tab_id: tabId });
    expect(stale).toMatchObject({
      success: false,
      contentItems: [{ text: "The target changed." }],
    });
    const empty = await call("empty", { action: "page_info" });
    expect(empty).toMatchObject({
      success: false,
      contentItems: [{ text: "This running dedicated browser session has no selected page." }],
    });
    expect(authorize).not.toHaveBeenCalled();
    expect(pipe.open).toHaveBeenCalledOnce();
    expect(pipe.send.mock.calls.some(([method]) => method === "Target.attachToTarget")).toBe(false);
    expect((await call("select", { action: "select_tab", tab_id: tabId })).success).toBe(true);
    expect((await call("read", { action: "page_info" })).success).toBe(true);
    expect(pipe.send.mock.calls.some(([method]) => method === "Page.navigate")).toBe(false);
  } finally {
    protocol.close();
  }
});

test("browser protocol: a missing extension route never reads or rebinds a call ID", async () => {
  const ops: string[] = [];
  const { turn, authorize } = fixture(undefined, undefined, async ({ op }) => {
    ops.push(op);
    if (op === "identity")
      return {
        ok: true,
        value: {
          shareId: "43ef72e1-d94b-4bd9-bd04-d5ef555ca348",
          tabId: 7,
          generation: 0,
          documentId: "99821ADB6BF459FAA21913789F530855",
          url: origin,
          title: "Fixture",
        },
      };
    if (op === "read") return { ok: true, value: { text: "fixture text", truncated: false } };
    throw new Error("Unexpected relay call");
  });
  const protocol = browserProtocol(turn);
  const route = { profile: "user", target: "extension" };
  try {
    const page = await protocol.call("page", { ...route, actions: [{ action: "page_info" }] });
    expect(page.success).toBe(true);
    const { page_id } = JSON.parse(page.contentItems[0].text);
    const missing = { actions: [{ action: "extract", page_id }] };
    const valid = { ...route, ...missing };
    const before = ops.slice();
    const approvals = authorize.mock.calls.length;
    const failure = await protocol.call("missing", missing);
    expect(failure).toMatchObject({
      success: false,
      contentItems: [{ text: expect.stringContaining('profile="user" and target="extension"') }],
    });
    expect(await protocol.call("missing", valid)).toMatchObject({
      success: false,
      contentItems: [{ text: "Desktop tool unavailable." }],
    });
    expect(ops).toEqual(before);
    expect(authorize).toHaveBeenCalledTimes(approvals);
    const read = await protocol.call("corrected", valid);
    expect(read.success).toBe(true);
    expect(JSON.parse(read.contentItems[0].text)).toMatchObject({ page_id, text: "fixture text" });
    expect(await protocol.call("corrected", valid)).toEqual(read);
    expect(await protocol.call("missing", missing)).toEqual(failure);
    expect(protocol.step).toHaveBeenCalledTimes(3);
    expect(ops.filter((op) => op === "read")).toHaveLength(1);
    expect(pipe.open).not.toHaveBeenCalled();
    expect(native.create).not.toHaveBeenCalled();
  } finally {
    protocol.close();
  }
});

test("browser protocol: a stale read after navigation does not mark the whole batch refused", async () => {
  const { turn, authorize } = fixture();
  const protocol = browserProtocol(turn);
  const batch = {
    actions: [
      { action: "goto_url", url: `${origin}/first` },
      { action: "page_info", tab_id: "B".repeat(32) },
      { action: "goto_url", url: `${origin}/never` },
    ],
  };
  try {
    const result = await protocol.call("batch", batch);
    const receipt = JSON.parse(result.contentItems[0].text);
    expect(receipt).toMatchObject({
      success: false,
      results: [{ action: "goto_url", value: { tab_id: tabId, url: `${origin}/first` } }],
      error: "The target changed.",
      do_not_replay: true,
    });
    expect(receipt).not.toHaveProperty("verdict");
    expect(receipt).toMatchObject({
      interrupted_action: "page_info",
      skipped_actions: ["goto_url"],
    });
    expect(readComputerStepOutcome(result.contentItems, "browser_exec", !result.success)).toBe(
      "browserFailed",
    );
    expect(await protocol.call("batch", batch)).toEqual(result);
    expect(protocol.step).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenCalledOnce();
    expect(
      pipe.send.mock.calls
        .filter(([method]) => method === "Page.navigate")
        .map(([, args]) => args.url),
    ).toEqual([`${origin}/first`]);
  } finally {
    protocol.close();
  }
});

test("browser protocol: a stale extract blocks the whole read group before any read runs", async () => {
  const { turn, authorize } = fixture();
  const protocol = browserProtocol(turn);
  const batch = {
    actions: [
      ...open().actions,
      { action: "page_info", tab_id: tabId },
      { action: "extract", tab_id: "B".repeat(32) },
      { action: "goto_url", url: `${origin}/never` },
    ],
  };
  try {
    const result = await protocol.call("group", batch);
    const receipt = JSON.parse(result.contentItems[0].text);
    expect(receipt).not.toHaveProperty("interrupted_action");
    expect(receipt).toMatchObject({
      success: false,
      results: [{ action: "goto_url", value: { tab_id: tabId } }],
      error: "The target changed.",
      skipped_actions: ["page_info", "extract", "goto_url"],
      do_not_replay: true,
    });
    expect(await protocol.call("group", batch)).toEqual(result);
    expect(authorize).toHaveBeenCalledOnce();
    expect(pipe.send.mock.calls.filter(([method]) => method === "Page.navigate")).toHaveLength(1);
    expect(pipe.send.mock.calls.some(([method]) => method === "Runtime.evaluate")).toBe(false);
  } finally {
    protocol.close();
  }
});

test("browser protocol: partial failure publishes only the fixed error for the code", async () => {
  const { turn, authorize } = fixture();
  const protocol = browserProtocol(turn);
  const failure = new DesktopToolError("changed");
  failure.message = "private target details";
  authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
  try {
    const result = await protocol.call("private", {
      actions: [...open().actions, { action: "goto_url", url: `${origin}/never` }],
    });
    expect(JSON.parse(result.contentItems[0].text)).toMatchObject({
      success: false,
      results: [{ action: "goto_url" }],
      interrupted_action: "goto_url",
      error: "The target changed.",
    });
    expect(result.contentItems[0].text).not.toContain(failure.message);
  } finally {
    protocol.close();
  }
});

test("browser protocol: declining a later navigation still blocks subsequent actions", async () => {
  const { turn, authorize } = fixture();
  const protocol = browserProtocol(turn);
  authorize
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new DesktopToolError("declined"));
  const batch = { actions: [...open().actions, { action: "goto_url", url: `${origin}/never` }] };
  try {
    const denied = await protocol.call("batch", batch);
    expect(denied).toMatchObject({
      success: false,
      contentItems: [{ text: expect.stringContaining("declined") }],
    });
    expect(await protocol.call("batch", batch)).toEqual(denied);
    expect((await protocol.call("later", open())).success).toBe(false);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(pipe.send.mock.calls.filter(([method]) => method === "Page.navigate")).toHaveLength(1);
  } finally {
    protocol.close();
  }
});

test("browser protocol: concurrent and settled duplicates do not replay a refused launch", async () => {
  const { turn, authorize } = fixture(undefined, async () => {
    throw new DesktopToolError("declined");
  });
  const protocol = browserProtocol(turn);
  try {
    const call = () => protocol.call("refused", open());
    const [first, concurrent] = await Promise.all([call(), call()]);
    expect(first).toMatchObject({
      success: false,
      contentItems: [{ text: expect.stringContaining("declined") }],
    });
    expect(concurrent).toEqual(first);
    expect(await call()).toEqual(first);
    expect(protocol.step).toHaveBeenCalledOnce();
    expect(authorize).toHaveBeenCalledOnce();
    expect(pipe.open).not.toHaveBeenCalled();
    expect(native.create).not.toHaveBeenCalled();
  } finally {
    protocol.close();
  }
});

test("mouse dispatch does not prove effect, and a lost release reply stops subsequent writes", async () => {
  const { turn } = fixture();
  const click = { action: "click_at_xy", tab_id: tabId, x: 40, y: 30 };
  try {
    await turn.exec(open());
    const dispatched = await turn.exec({ actions: [click] });
    expect(JSON.parse(dispatched.text)).toMatchObject({
      success: true,
      results: [
        {
          action: "click_at_xy",
          value: { dispatched: true, verdict: { status: "unverified" }, do_not_replay: true },
        },
      ],
    });
    await expect(turn.exec({ actions: [click] })).rejects.toMatchObject({ code: "not_allowed" });
    await turn.exec(wait(200));
    await expect(turn.exec({ actions: [click] })).rejects.toMatchObject({ code: "not_allowed" });
    await turn.exec(observe);
    pipe.send.mockClear();
    loseMouseRelease = true;
    const markDispatched = vi.fn();
    const releaseDispatchTracking = vi.fn();
    const enableDispatchTracking = vi.fn(() => releaseDispatchTracking);
    const interrupted = await turn.exec({ actions: [click] }, undefined, undefined, {
      enableDispatchTracking,
      markDispatched,
    });
    expect(enableDispatchTracking).toHaveBeenCalledOnce();
    expect(releaseDispatchTracking).toHaveBeenCalledOnce();
    expect(markDispatched).toHaveBeenCalledOnce();
    expect(releaseDispatchTracking).toHaveBeenCalledBefore(markDispatched);
    expect(JSON.parse(interrupted.text)).toMatchObject({
      success: false,
      interrupted_action: "click_at_xy",
      verdict: { status: "unverified" },
      do_not_replay: true,
      results: [],
    });
    await expect(turn.exec({ actions: [click] })).rejects.toMatchObject({ code: "not_allowed" });
    const current = await turn.exec(observe);
    expect(JSON.parse(current.text)).toMatchObject({
      success: true,
      results: [{ action: "page_info" }],
    });
    expect(
      pipe.send.mock.calls
        .filter(([method]) => method === "Input.dispatchMouseEvent")
        .map(([, params]) => params.type),
    ).toEqual(["mousePressed", "mouseReleased"]);
    expect(pipe.open).toHaveBeenCalledOnce();
  } finally {
    turn.close();
  }
});

test.each([
  ["approval", "The desktop tool call stopped before dispatch."],
  ["opaque startup", "Desktop tool unavailable."],
  ["CDP write", "The desktop tool call stopped after dispatch; its effect is unknown."],
] as const)(
  "the protocol reports current Computer dispatch evidence at %s",
  async (phase, text) => {
    const reached = Promise.withResolvers<void>();
    const unblock = Promise.withResolvers<void>();
    const { turn } = fixture(undefined, async () => {
      if (phase === "approval") {
        reached.resolve();
        await unblock.promise;
      }
    });
    const session = createDesktopToolTurn("thread", new Set(["browser_exec"]), turn.step);
    const control = new AbortController();
    session.bind("turn");
    const args =
      phase === "CDP write"
        ? { actions: [{ action: "click_at_xy", tab_id: tabId, x: 40, y: 30 }] }
        : open();
    try {
      if (phase === "opaque startup") {
        pipe.open.mockImplementationOnce(async () => {
          reached.resolve();
          await unblock.promise;
          throw new DesktopToolError("computer_stopped");
        });
      } else if (phase === "CDP write") {
        await turn.exec(open());
        const send = pipe.send.getMockImplementation()!;
        pipe.send.mockImplementation(async (method, params, attachment, onDispatch) => {
          if (method !== "Input.dispatchMouseEvent")
            return send(method, params, attachment, onDispatch);
          onDispatch?.();
          reached.resolve();
          await unblock.promise;
          throw new DesktopToolError("computer_stopped");
        });
      }
      const pending = session.request(
        {
          threadId: "thread",
          turnId: "turn",
          callId: "dispatch",
          namespace: null,
          tool: "browser_exec",
          arguments: args,
        },
        control.signal,
      );
      await reached.promise;
      control.abort();
      await expect(pending).resolves.toEqual({
        success: false,
        contentItems: [{ type: "inputText", text }],
      });
    } finally {
      unblock.resolve();
      session.close();
      turn.close();
    }
  },
);

const preparedInputs = [
  { action: "click", selector: "#submit" },
  { action: "fill_input", selector: "#query", text: "fixture" },
] as const;

test.each(preparedInputs)(
  "$action checks approval again before DOM preparation and records only the sent evaluation",
  async (entry) => {
    let revoked = false;
    const { turn } = fixture(undefined, async () => () => {
      if (revoked) throw new DesktopToolError("computer_authorization_expired");
    });
    const markDispatched = vi.fn();
    try {
      await turn.exec(open());
      pipe.send.mockClear();
      const send = pipe.send.getMockImplementation()!;
      pipe.send.mockImplementation(async (method, ...args) => {
        const result = await send(method, ...args);
        if (method === "Page.createIsolatedWorld") revoked = true;
        return result;
      });
      await expect(
        turn.exec({ actions: [entry] }, undefined, undefined, { markDispatched }),
      ).rejects.toMatchObject({ code: "computer_authorization_expired" });
      expect(pipe.send.mock.calls.some(([method]) => method === "Runtime.evaluate")).toBe(false);
      expect(markDispatched).not.toHaveBeenCalled();
    } finally {
      turn.close();
    }
  },
);

test.each(preparedInputs)(
  "$action preparation refusal is not a final input dispatch",
  async (entry) => {
    const { turn } = fixture();
    const markDispatched = vi.fn();
    try {
      await turn.exec(open());
      pipe.send.mockClear();
      waitFixture = () => false;
      await expect(
        turn.exec({ actions: [entry] }, undefined, undefined, { markDispatched }),
      ).rejects.toMatchObject({ code: "not_allowed" });
      expect(markDispatched).toHaveBeenCalledOnce();
      expect(pipe.send.mock.calls.some(([method]) => method.startsWith("Input."))).toBe(false);
    } finally {
      turn.close();
    }
  },
);

test.each(preparedInputs)(
  "$action interrupted at DOM preparation records a possible effect without sending final input",
  async (entry) => {
    const { turn } = fixture();
    const control = new AbortController();
    const session = createDesktopToolTurn("thread", new Set(["browser_exec"]), turn.step);
    session.bind("turn");
    try {
      await turn.exec(open());
      pipe.send.mockClear();
      const send = pipe.send.getMockImplementation()!;
      pipe.send.mockImplementation(async (method, params, attachment, onDispatch) => {
        if (method !== "Runtime.evaluate") return send(method, params, attachment, onDispatch);
        onDispatch?.();
        control.abort();
        throw new DesktopToolError("computer_stopped");
      });
      const result = await session.request(
        {
          threadId: "thread",
          turnId: "turn",
          callId: "prepare",
          namespace: null,
          tool: "browser_exec",
          arguments: { actions: [entry] },
        },
        control.signal,
      );
      expect(result).toEqual({
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: "The desktop tool call stopped after dispatch; its effect is unknown.",
          },
        ],
      });
      expect(pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(
        1,
      );
      expect(pipe.send.mock.calls.some(([method]) => method.startsWith("Input."))).toBe(false);
    } finally {
      session.close();
      turn.close();
    }
  },
);

test("a read before a navigation cannot verify a different committed document", async () => {
  const { turn, authorize } = fixture();
  const destination = `${origin}/destination`;
  const navigation = (path: string) => ({ action: "goto_url", url: `${origin}/${path}` });
  const click = { actions: [{ action: "click_at_xy", tab_id: tabId, x: 40, y: 30 }] };
  try {
    await turn.exec(open());
    const send = pipe.send.getMockImplementation()!;
    pipe.send.mockImplementation(async (method: string, params) => {
      if (method === "Page.navigate" && params.url === destination) {
        url = destination;
        return { frameId: tabId, loaderId: "not-the-committed-document" };
      }
      return send(method, params);
    });
    const interrupted = await turn.exec({
      actions: [...observe.actions, navigation("destination"), navigation("next")],
    });
    expect(JSON.parse(interrupted.text)).toMatchObject({
      success: false,
      interrupted_action: "goto_url",
      results: [{ action: "page_info" }],
      verdict: { status: "unverified" },
      do_not_replay: true,
    });
    authorize.mockClear();
    await expect(turn.exec(click)).rejects.toMatchObject({ code: "not_allowed" });
    expect(authorize).not.toHaveBeenCalled();
    expect(pipe.send.mock.calls.filter(([method]) => method === "Page.navigate")).toHaveLength(2);
    expect(
      pipe.send.mock.calls.filter(([method]) => method === "Input.dispatchMouseEvent"),
    ).toEqual([]);
    await turn.exec(observe);
    expect(JSON.parse((await turn.exec(click)).text).results[0].value.dispatched).toBe(true);
  } finally {
    turn.close();
  }
});

test("a redirected document permits later navigation only after successful readback", async () => {
  const { turn, authorize } = fixture();
  const requested = `${origin}/redirect`;
  const redirected = `${origin}/final`;
  const next = `${origin}/next`;
  const navigation = (url: string) => ({ action: "goto_url", url });
  try {
    await turn.exec(open());
    const send = pipe.send.getMockImplementation()!;
    pipe.send.mockImplementation(async (method: string, params) => {
      if (method === "Page.navigate" && params.url === requested)
        return send(method, { ...params, url: redirected });
      return send(method, params);
    });
    const skipped = await turn.exec({ actions: [navigation(requested), navigation(next)] });
    expect(JSON.parse(skipped.text)).toMatchObject({
      success: false,
      skipped_action: "goto_url",
      results: [{ value: { redirected: true, verdict: { status: "unverified" } } }],
    });
    expect(JSON.parse(skipped.text)).not.toHaveProperty("interrupted_action");
    expect(pipe.send.mock.calls.filter(([method]) => method === "Page.navigate")).toHaveLength(2);

    await turn.exec(observe);
    authorize.mockClear();
    const read = await turn.exec({
      actions: [navigation(requested), ...observe.actions, navigation(next)],
    });
    expect(JSON.parse(read.text)).toMatchObject({
      success: true,
      results: [{ value: { redirected: true } }, { action: "page_info" }, { value: { url: next } }],
    });
    expect(authorize).toHaveBeenCalledTimes(3);
  } finally {
    turn.close();
  }
});

test("a closed tab requires listing, a separately approved selection, and readback before input", async () => {
  const { turn, authorize } = fixture();
  const nextId = "B".repeat(32);
  const click = (id: string) => ({
    actions: [{ action: "click_at_xy", tab_id: id, x: 40, y: 30 }],
  });
  const select = { action: "select_tab", tab_id: nextId };
  const read = { action: "page_info", tab_id: nextId };
  let closed = false;
  let nextUrl = `${origin}/next`;
  const send = pipe.send.getMockImplementation()!;
  pipe.send.mockImplementation(async (method: string, params) => {
    switch (method) {
      case "Target.getTargets": {
        const original = closed ? [] : [{ targetId: tabId, type: "page", url, title: "Original" }];
        const replacement =
          url === "about:blank"
            ? []
            : [{ targetId: nextId, type: "page", url: nextUrl, title: "Next" }];
        return { targetInfos: [...original, ...replacement] };
      }
      case "Input.dispatchMouseEvent":
        if (!closed && params.type === "mouseReleased") {
          closed = true;
          emit("Target.detachedFromTarget", { sessionId: "attachment" });
        }
        break;
      case "Page.getFrameTree":
        if (closed) return { frameTree: { frame: { id: nextId, url: nextUrl, loaderId } } };
        break;
    }
    return send(method, params);
  });
  try {
    await turn.exec(open());
    await turn.exec({ actions: [{ action: "list_tabs" }] });
    await turn.exec(click(tabId));
    authorize.mockClear();
    await expect(turn.exec({ actions: [select] })).rejects.toMatchObject({ code: "not_allowed" });
    expect(authorize).not.toHaveBeenCalled();
    const listed = await turn.exec({ actions: [{ action: "list_tabs" }] });
    expect(JSON.parse(listed.text)).toMatchObject({
      results: [{ value: [{ tab_id: nextId, selected: false }] }],
    });
    authorize.mockClear();
    await expect(turn.exec({ actions: [{ action: "page_info" }] })).rejects.toMatchObject({
      code: "not_allowed",
    });
    await expect(turn.exec({ actions: [select, read] })).rejects.toMatchObject({
      code: "not_allowed",
    });
    await expect(turn.exec(click(nextId))).rejects.toMatchObject({ code: "not_allowed" });
    expect(authorize).not.toHaveBeenCalled();
    authorize.mockImplementationOnce(async () => {
      nextUrl = `${origin}/changed-after-approval`;
    });
    await expect(turn.exec({ actions: [select] })).rejects.toMatchObject({ code: "changed" });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        approval: expect.objectContaining({ scopes: ["once"] }),
        computerTarget: expect.objectContaining({ id: nextId }),
      }),
      expect.anything(),
    );
    expect(
      pipe.send.mock.calls.filter(([method]) => method === "Target.activateTarget"),
    ).toHaveLength(1);
    await turn.exec({ actions: [{ action: "list_tabs" }] });
    await turn.exec({ actions: [select] });
    await expect(turn.exec(click(nextId))).rejects.toMatchObject({ code: "not_allowed" });
    await turn.exec({ actions: [read] });
    expect(JSON.parse((await turn.exec(click(nextId))).text).results[0].value.dispatched).toBe(
      true,
    );
  } finally {
    turn.close();
  }
});

test.each(["detach event", "target list"])(
  "a tab closed after completed readback invalidates old target IDs via the %s",
  async (loss) => {
    const { turn, authorize } = fixture();
    const nextId = "B".repeat(32);
    const nextUrl = `${origin}/next`;
    const click = (id: string) => ({
      actions: [{ action: "click_at_xy", tab_id: id, x: 40, y: 30 }],
    });
    const select = { action: "select_tab", tab_id: nextId };
    const read = { action: "page_info", tab_id: nextId };
    const list = { actions: [{ action: "list_tabs" }] };
    let closed = false;
    const send = pipe.send.getMockImplementation()!;
    pipe.send.mockImplementation(async (method: string, params) => {
      if (method === "Target.getTargets" && url !== "about:blank") {
        const original = closed ? [] : [{ targetId: tabId, type: "page", url, title: "Original" }];
        return {
          targetInfos: [
            ...original,
            { targetId: nextId, type: "page", url: nextUrl, title: "Next" },
          ],
        };
      }
      if (method === "Page.getFrameTree" && closed)
        return { frameTree: { frame: { id: nextId, url: nextUrl, loaderId } } };
      return send(method, params);
    });
    try {
      await turn.exec(open());
      await turn.exec(list);
      await turn.exec(click(tabId));
      expect(JSON.parse((await turn.exec(observe)).text).success).toBe(true);
      closed = true;
      if (loss === "detach event") emit("Target.detachedFromTarget", { sessionId: "attachment" });
      authorize.mockClear();
      await expect(turn.exec({ actions: [select] })).rejects.toMatchObject({ code: "not_allowed" });
      if (loss === "detach event")
        await expect(turn.exec(open())).rejects.toMatchObject({ code: "not_allowed" });
      expect(authorize).not.toHaveBeenCalled();
      expect(
        pipe.send.mock.calls.filter(([method]) => method === "Target.activateTarget"),
      ).toHaveLength(1);
      await turn.exec(list);
      authorize.mockClear();
      await expect(turn.exec({ actions: [select, read] })).rejects.toMatchObject({
        code: "not_allowed",
      });
      expect(authorize).not.toHaveBeenCalled();
      await turn.exec({ actions: [select] });
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({ oneShot: true }),
        expect.anything(),
      );
      await expect(turn.exec(click(nextId))).rejects.toMatchObject({ code: "not_allowed" });
      expect(
        pipe.send.mock.calls.filter(([method]) => method === "Input.dispatchMouseEvent"),
      ).toHaveLength(2);
      await turn.exec({ actions: [read] });
      expect(JSON.parse((await turn.exec(click(nextId))).text).results[0].value.dispatched).toBe(
        true,
      );
    } finally {
      turn.close();
    }
  },
);

test("a lost dialog response permits read-only inspection of the original dialog", async () => {
  const { turn } = fixture();
  const info = { actions: [{ action: "dialog_info" }] };
  try {
    await turn.exec(open());
    emit(
      "Page.javascriptDialogOpening",
      { type: "confirm", url, message: "Continue?" },
      "attachment",
    );
    const before = JSON.parse((await turn.exec(info)).text).results[0].value;
    const reply = {
      actions: [
        {
          action: "handle_dialog",
          dialog_id: before.dialog_id,
          tab_id: before.tab_id,
          accept: true,
        },
      ],
    };
    loseDialogReply = true;
    expect(JSON.parse((await turn.exec(reply)).text)).toMatchObject({
      verdict: { status: "unverified" },
      do_not_replay: true,
      interrupted_action: "handle_dialog",
    });
    await expect(turn.exec(reply)).rejects.toMatchObject({ code: "not_allowed" });
    expect(JSON.parse((await turn.exec(info)).text)).toMatchObject({
      success: true,
      results: [{ value: before }],
    });
    await expect(turn.exec(reply)).rejects.toMatchObject({ code: "not_allowed" });
    expect(
      pipe.send.mock.calls.filter(([method]) => method === "Page.handleJavaScriptDialog"),
    ).toHaveLength(1);
    expect(pipe.open).toHaveBeenCalledOnce();
  } finally {
    turn.close();
  }
});

test("handoff requires an exact target and disallows a batch or model-supplied prompt", () => {
  expect(parseBrowserArguments(handoff).actions).toEqual(handoff.actions);
  for (const actions of [
    [{ action: "handoff" }],
    [{ action: "handoff", tab_id: tabId, text: "prompt" }],
    [...handoff.actions, ...observe.actions],
  ])
    expect(() => parseBrowserArguments({ actions })).toThrow();
});

test("hands back only after manual same-origin changes, without observations or permission grants during the pause", async () => {
  const shown = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<boolean>();
  const { turn, makeTurn, authorize } = fixture(async () => {
    shown.resolve();
    return answer.promise;
  });
  const other = makeTurn();
  try {
    await turn.exec(open());
    await turn.exec(observe);
    await turn.exec({ action: "list_apps" }, "computer_use");
    const pending = turn.exec(handoff);
    await Promise.race([shown.promise, pending]);
    expect(native.close).toHaveBeenCalledOnce();
    pipe.send.mockClear();
    authorize.mockClear();
    await expect(turn.exec(observe)).rejects.toMatchObject({ code: "busy" });
    await expect(other.exec(observe)).rejects.toThrow("fixture desktop lock busy");
    await expect(other.exec({ action: "list_apps" }, "computer_use")).rejects.toThrow(
      "fixture desktop lock busy",
    );
    expect(pipe.send).not.toHaveBeenCalled();
    url = `${origin}/after-login?private=value`;
    loaderId = "after";
    answer.resolve(true);
    const result = await pending;
    expect(JSON.parse(result.text)).toEqual({
      success: true,
      session: "default",
      profile: "fresh",
      headed: true,
      results: [{ action: "handoff", value: { status: "resumed", do_not_replay: true } }],
    });
    expect(result.image).toBeUndefined();
    expect(result.screen).toBe("reset");
    expect(authorize).not.toHaveBeenCalled();
    expect(
      pipe.send.mock.calls
        .filter(([method]) => method === "Runtime.evaluate")
        .map(([, params]) => params.expression),
    ).toEqual(["document.visibilityState"]);
    waitFixture = () => true;
    await turn.exec(wait());
    await expect(
      turn.exec({ actions: [{ action: "click", selector: "#submit" }] }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    waitFixture = undefined;
    preparedSource = undefined;
    preparedLoader = undefined;
    authorize.mockClear();
    await turn.exec(observe);
    expect(authorize).toHaveBeenCalledOnce();
  } finally {
    answer.resolve(false);
    turn.close();
    other.close();
  }
});

test.each(["deny", "origin", "window", "minimized", "background", "detach", "abort"])(
  "retires the original Chrome session when handoff cannot resume (%s)",
  async (reason) => {
    const abort = new AbortController();
    const callback = vi.fn(async () => {
      switch (reason) {
        case "origin":
          url = "https://other.example";
          break;
        case "window":
          windowId++;
          break;
        case "minimized":
          windowState = "minimized";
          break;
        case "background":
          visible = false;
          break;
        case "detach":
          emit("Target.detachedFromTarget", { sessionId: "attachment" });
          break;
        case "abort":
          abort.abort();
          break;
      }
      return reason !== "deny";
    });
    const { turn } = fixture(callback);
    try {
      await turn.exec(open());
      pipe.send.mockClear();
      const pending = turn.exec(handoff, "browser_exec", abort.signal);
      await expect(pending).rejects.toMatchObject({ code: "computer_stopped" });
      expect(callback).toHaveBeenCalledOnce();
      expect(pipe.close).toHaveBeenCalledOnce();
      expect(
        pipe.send.mock.calls
          .filter(([method]) => method === "Runtime.evaluate")
          .every(([, params]) => params.expression === "document.visibilityState"),
      ).toBe(true);
      expect(pipe.open).toHaveBeenCalledOnce();
      if (reason !== "abort") {
        const next = await turn.exec(open());
        expect(JSON.parse(next.text).status).toBe("session_expired");
        expect(pipe.open).toHaveBeenCalledOnce();
      }
    } finally {
      turn.close();
    }
  },
);

test("never prompts or launches for an absent route or a missing or hidden session", async () => {
  const confirm = vi.fn(async () => true);
  const admitted = fixture(confirm).turn;
  const unsupported = fixture().turn;
  try {
    await expect(admitted.exec(handoff)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(unsupported.exec(handoff)).rejects.toMatchObject({ code: "not_allowed" });
    expect(pipe.open).not.toHaveBeenCalled();
    await admitted.exec(open(false));
    await expect(admitted.exec(handoff)).rejects.toMatchObject({ code: "not_allowed" });
    expect(confirm).not.toHaveBeenCalled();
    expect(pipe.open).toHaveBeenCalledOnce();
  } finally {
    admitted.close();
    unsupported.close();
  }
});

test.each(["moved", "background", "script"])(
  "refuses handoff before opening the card (%s)",
  async (reason) => {
    const confirm = vi.fn(async () => true);
    const { turn } = fixture(confirm);
    try {
      await turn.exec(open());
      if (reason === "moved") windowId++;
      if (reason === "background") visible = false;
      if (reason === "script") await turn.exec({ actions: [{ action: "js", expression: "1" }] });
      await expect(turn.exec(handoff)).rejects.toMatchObject({ code: "computer_stopped" });
      expect(confirm).not.toHaveBeenCalled();
      expect(pipe.close).toHaveBeenCalledOnce();
    } finally {
      turn.close();
    }
  },
);

test("wait_for_element binds an exact tab or follows leading navigation in a read-only batch", () => {
  const action = wait().actions[0]!;
  const { timeout_ms: _, ...ticket } = action;
  expect(parseBrowserArguments({ actions: [ticket] }).actions[0]).toMatchObject({
    timeout_ms: 3000,
  });
  for (const candidate of [
    { ...action, tab_id: undefined },
    { ...action, selector: "" },
    { ...action, timeout_ms: 0 },
    { ...action, timeout_ms: 10001 },
    { ...action, timeout_ms: 50.5 },
    { ...action, expression: "1" },
  ])
    expect(() => parseBrowserArguments({ actions: [candidate] })).toThrow();
  expect(parseBrowserArguments({ actions: [action, ...observe.actions] }).actions).toHaveLength(2);
  const withoutTab = { ...action, tab_id: undefined };
  expect(parseBrowserArguments({ actions: [...open().actions, withoutTab] }).actions).toHaveLength(
    2,
  );
  for (const actions of [
    [withoutTab, ...observe.actions],
    [action, { action: "click", selector: "#submit" }],
    [...open().actions, withoutTab, { action: "js", expression: "1" }],
  ])
    expect(() => parseBrowserArguments({ actions })).toThrow();
});

test("one startup decision covers planned reads; only an explicit task decision covers later calls", async () => {
  const gate = createComputerApprovalGate({
    expiresAt: Date.now() + 60_000,
    turnId: "turn",
    recipient: { id: "model", label: "Model" },
    onRevoke: () => {},
  });
  let scope: "once" | "task" = "once";
  const ask = vi.fn(async (_approval: unknown) => ({ version: 1 as const, scope }));
  const { turn } = fixture(undefined, (details) =>
    gate.authorize(details, {
      workspacePath: "workspace",
      threadId: "thread",
      checkOwner: () => {},
      ask,
    }),
  );
  const { tab_id: _, ...waitAction } = wait().actions[0]!;
  waitFixture = () => true;
  try {
    const start = await turn.exec({
      actions: [...open().actions, waitAction, { action: "page_info" }],
    });
    expect(JSON.parse(start.text).results.map(({ action }: { action: string }) => action)).toEqual([
      "goto_url",
      "wait_for_element",
      "page_info",
    ]);
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        capabilities: ["launch", "navigate", "read"],
        scopes: ["once"],
      }),
    );
    const boundRead = { actions: [...wait().actions, ...observe.actions] };
    await turn.exec(boundRead);
    expect(ask).toHaveBeenCalledTimes(2);
    scope = "task";
    await turn.exec(boundRead);
    expect(ask).toHaveBeenCalledTimes(3);
    await turn.exec(observe);
    expect(ask).toHaveBeenCalledTimes(3);
    scope = "once";
    await turn.exec({
      actions: [{ action: "click_at_xy", tab_id: tabId, x: 1, y: 1 }],
    });
    await turn.exec(observe);
    await turn.exec({ actions: [{ action: "js", expression: "1" }] });
    expect(ask).toHaveBeenCalledTimes(5);
    expect(ask.mock.lastCall).toEqual([expect.objectContaining({ scopes: ["once"] })]);
  } finally {
    turn.close();
    gate.dispose();
  }
});

test("a warm observation context still stops before reading a replacement document", async () => {
  const { turn, authorize } = fixture();
  // Change the document between the two reads, after the first read's own validation.
  const navigateAfterProbe = pipe.send.getMockImplementation()!;
  let endFirstProbe = false;
  let replaceDocument = false;
  pipe.send.mockImplementation(async (method: string, params) => {
    const result = await navigateAfterProbe(method, params);
    if (
      replaceDocument &&
      method === "Runtime.evaluate" &&
      params.expression === "document.readyState"
    )
      endFirstProbe = true;
    if (method === "Page.getFrameTree" && endFirstProbe) {
      endFirstProbe = false;
      loaderId = "replacement";
    }
    return result;
  });
  try {
    await turn.exec(open());
    const batch = { actions: [{ action: "wait_for_load" }, ...observe.actions] };
    await expect(turn.exec(batch)).resolves.toMatchObject({
      text: expect.stringContaining("page_info"),
    });
    replaceDocument = true;
    authorize.mockClear();
    pipe.send.mockClear();
    await expect(turn.exec(batch)).rejects.toMatchObject({
      code: "computer_stopped",
    });
    expect(authorize).toHaveBeenCalledOnce();
    expect(pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(
      1,
    );
  } finally {
    turn.close();
  }
});

test("recovers a missing warm context by rechecking and installing the fixed extract reader once", async () => {
  const { turn, authorize } = fixture();
  const underlying = pipe.send.getMockImplementation()!;
  let rejectWarm = false;
  pipe.send.mockImplementation(async (method: string, params) => {
    if (rejectWarm && method === "Runtime.evaluate") {
      rejectWarm = false;
      throw new MissingExecutionContext();
    }
    return underlying(method, params);
  });
  const extract = (offset: number) => ({ actions: [{ action: "extract", offset, limit: 5 }] });
  try {
    await turn.exec(open());
    await turn.exec(extract(0));
    authorize.mockClear();
    pipe.send.mockClear();
    rejectWarm = true;
    await expect(turn.exec(extract(5))).resolves.toMatchObject({
      text: expect.stringContaining('"success":true'),
    });
    expect(authorize).toHaveBeenCalledOnce();
    const calls = pipe.send.mock.calls;
    const missing = calls.findIndex(([method]) => method === "Runtime.evaluate");
    const cold = calls.findIndex(([method]) => method === "Page.createIsolatedWorld");
    expect(cold).toBeGreaterThan(missing);
    expect(calls[missing]![1].expression).toBe("globalThis.codexbunExtract(5, 5, 50000)");
    expect(calls.slice(missing + 1, cold).map(([method]) => method)).toEqual([
      "Target.getTargets",
      "Page.getFrameTree",
    ]);
    expect(
      calls.slice(cold + 1).find(([method]) => method === "Runtime.evaluate")?.[1].expression,
    ).toContain("globalThis.codexbunExtract =");
    expect(calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(2);
    expect(calls.filter(([method]) => method === "Page.createIsolatedWorld")).toHaveLength(1);
  } finally {
    turn.close();
  }
});

test.each(["replacement", "dialog", "unknown", "cold", "script", "expired"] as const)(
  "does not restart a fixed read for %s",
  async (failure) => {
    let allow = true;
    const { turn } = fixture(undefined, async () => () => {
      if (!allow) throw new DesktopToolError("not_allowed");
    });
    const underlying = pipe.send.getMockImplementation()!;
    let reject = false;
    pipe.send.mockImplementation(async (method: string, params) => {
      if (reject && method === "Runtime.evaluate") {
        if (failure === "replacement") loaderId = "replacement";
        if (failure === "dialog") {
          emit(
            "Page.javascriptDialogOpening",
            { type: "alert", url, message: "pause" },
            "attachment",
          );
          emit("Page.javascriptDialogClosed", {}, "attachment");
        }
        if (failure === "expired") allow = false;
        if (failure === "unknown") throw new DesktopToolError("computer_stopped");
        throw new MissingExecutionContext();
      }
      return underlying(method, params);
    });
    try {
      await turn.exec(open());
      if (failure !== "cold") await turn.exec(observe);
      pipe.send.mockClear();
      reject = true;
      if (failure === "script") {
        const result = await turn.exec({ actions: [{ action: "js", expression: "1" }] });
        expect(JSON.parse(result.text)).toMatchObject({
          success: false,
          interrupted_action: "js",
          do_not_replay: true,
        });
      } else {
        await expect(turn.exec(observe)).rejects.toMatchObject({
          code:
            failure === "expired"
              ? "not_allowed"
              : failure === "replacement"
                ? "changed"
                : "computer_stopped",
        });
      }
      expect(pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(
        1,
      );
      expect(
        pipe.send.mock.calls.filter(([method]) => method === "Page.createIsolatedWorld"),
      ).toHaveLength(failure === "cold" || failure === "script" ? 1 : 0);
    } finally {
      turn.close();
    }
  },
);

test("an element wait timeout stops all remaining batch actions and names them", async () => {
  const { turn } = fixture();
  try {
    await turn.exec(open());
    pipe.send.mockClear();
    waitFixture = () => false;
    const result = await turn.exec({
      actions: [...wait(150).actions, ...observe.actions, { action: "extract" }],
    });
    expect(JSON.parse(result.text)).toMatchObject({
      success: false,
      results: [{ action: "wait_for_element", value: { status: "timeout" } }],
      skipped_action: "page_info",
      skipped_actions: ["page_info", "extract"],
    });
    const evaluations = pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate");
    expect(evaluations.length).toBeGreaterThan(0);
    expect(
      evaluations.every(([, params]) => params.expression.includes("codexbunVisibleElement")),
    ).toBe(true);
  } finally {
    turn.close();
  }
});

test("wait_for_element waits through disabled and duplicate candidates without a write approval or CDP input", async () => {
  const { turn, authorize } = fixture();
  class Element {
    matches() {
      return false;
    }
    closest() {
      return null;
    }
    checkVisibility() {
      return true;
    }
    getBoundingClientRect() {
      return { width: 40, height: 20, left: 20, top: 20, right: 60, bottom: 40 };
    }
    contains(target: unknown) {
      return target === this;
    }
  }
  const target = new Element();
  const disabled = new Element();
  disabled.matches = () => true;
  let probes = 0;
  try {
    await turn.exec(open());
    const loaded = await turn.exec({ actions: [{ action: "wait_for_load", tab_id: tabId }] });
    expect(JSON.parse(loaded.text).results[0].value).toEqual({ ready: true });
    authorize.mockClear();
    pipe.send.mockClear();
    waitFixture = (expression) =>
      runInNewContext(
        expression,
        {
          HTMLElement: Element,
          innerWidth: 800,
          innerHeight: 600,
          document: {
            querySelectorAll: () =>
              ++probes === 1 ? [disabled] : probes === 2 ? [disabled, target] : [target],
            elementFromPoint: () => target,
          },
        },
        { timeout: 100 },
      );
    const result = await turn.exec(wait());
    expect(JSON.parse(result.text).results[0].value).toEqual({ status: "ready" });
    expect(probes).toBe(3);
    const probesSent = pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate");
    expect(probesSent).toHaveLength(3);
    expect(probesSent[0]![1].expression).toContain("function (selector)");
    expect(probesSent.slice(1).map(([, params]) => params.expression)).toEqual([
      'globalThis.codexbunVisibleElement("#submit")',
      'globalThis.codexbunVisibleElement("#submit")',
    ]);
    // The prior wait_for_load created the context. No world is created during these three probes.
    expect(pipe.send.mock.calls.some(([method]) => method === "Page.createIsolatedWorld")).toBe(
      false,
    );
    expect(authorize).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ approval: expect.objectContaining({ capabilities: ["read"] }) }),
      expect.any(AbortSignal),
    );
    expect(pipe.send.mock.calls.every(([method]) => !method.startsWith("Input."))).toBe(true);
  } finally {
    turn.close();
  }
});

test("wait_for_element returns a bounded timeout for transparent or non-visible matches", async () => {
  const { turn } = fixture();
  class Hidden {
    matches() {
      return false;
    }
    closest() {
      return null;
    }
    checkVisibility(options: { opacityProperty?: boolean; visibilityProperty?: boolean }) {
      expect(options).toMatchObject({ opacityProperty: true, visibilityProperty: true });
      return false;
    }
  }
  try {
    await turn.exec(open());
    waitFixture = (expression) =>
      runInNewContext(
        expression,
        {
          HTMLElement: Hidden,
          document: { querySelectorAll: () => [new Hidden()] },
        },
        { timeout: 100 },
      );
    const result = await turn.exec(wait(150));
    expect(JSON.parse(result.text)).toMatchObject({
      success: true,
      results: [{ action: "wait_for_element", value: { status: "timeout" } }],
    });
  } finally {
    turn.close();
  }
});

test("wait_for_element stops when the document changes during a read", async () => {
  const { turn } = fixture();
  try {
    await turn.exec(open());
    waitFixture = () => {
      loaderId = "different-document";
      return true;
    };
    await expect(turn.exec(wait())).rejects.toMatchObject({ code: "computer_stopped" });
  } finally {
    turn.close();
  }
});

test("cancelling wait_for_element stops the owned browser without a second probe", async () => {
  const { turn } = fixture();
  const owner = new AbortController();
  try {
    await turn.exec(open());
    const probe = vi.fn(() => {
      owner.abort();
      return true;
    });
    waitFixture = probe;
    await expect(turn.exec(wait(), "browser_exec", owner.signal)).rejects.toMatchObject({
      code: "computer_stopped",
    });
    expect(probe).toHaveBeenCalledOnce();
    expect(pipe.close).toHaveBeenCalledOnce();
  } finally {
    turn.close();
  }
});

test.each(["ready", "timeout"])(
  "an element wait cannot re-anchor a moved Chrome tab (%s)",
  async (status) => {
    const confirm = vi.fn(async () => true);
    const { turn } = fixture(confirm);
    try {
      await turn.exec(open());
      windowId++;
      waitFixture = () => status === "ready";
      const result = await turn.exec(wait(150));
      expect(JSON.parse(result.text).results[0].value).toEqual({ status });
      await expect(turn.exec(handoff)).rejects.toMatchObject({ code: "computer_stopped" });
      expect(confirm).not.toHaveBeenCalled();
      expect(pipe.close).toHaveBeenCalledOnce();
    } finally {
      turn.close();
    }
  },
);

test("an ordinary read cannot re-anchor a previously approved tab to a different window", async () => {
  const confirm = vi.fn(async () => true);
  const { turn } = fixture(confirm);
  try {
    await turn.exec(open());
    await turn.exec(observe);
    windowId++;
    await turn.exec(observe);
    await expect(turn.exec(handoff)).rejects.toMatchObject({ code: "computer_stopped" });
    expect(confirm).not.toHaveBeenCalled();
    expect(pipe.close).toHaveBeenCalledOnce();
  } finally {
    turn.close();
  }
});

test("a read operation reuses the compiled helper with a new selector until the loader changes", async () => {
  const { turn, authorize } = fixture();
  try {
    await turn.exec(open());
    const probes = [] as string[];
    waitFixture = (expression) => {
      probes.push(expression);
      return true;
    };
    const executeWait = (selector: string) =>
      turn.exec({
        actions: [{ action: "wait_for_element", tab_id: tabId, selector, timeout_ms: 1_000 }],
      });
    const readMethods = () =>
      pipe.send.mock.calls.filter(
        ([method]) => method === "Page.createIsolatedWorld" || method === "Runtime.evaluate",
      );
    authorize.mockClear();
    pipe.send.mockClear();
    await executeWait("#first");
    expect(readMethods().map(([method]) => method)).toEqual([
      "Page.createIsolatedWorld",
      "Runtime.evaluate",
    ]);
    expect(readMethods()[1]![1].expression).toContain("function (selector)");
    pipe.send.mockClear();
    await executeWait("#second");
    expect(readMethods()).toEqual([
      [
        "Runtime.evaluate",
        expect.objectContaining({
          expression: 'globalThis.codexbunVisibleElement("#second")',
        }),
        "attachment",
      ],
    ]);
    loaderId = "new-loader-same-url";
    pipe.send.mockClear();
    await executeWait("#third");
    expect(readMethods().map(([method]) => method)).toEqual([
      "Page.createIsolatedWorld",
      "Runtime.evaluate",
    ]);
    expect(readMethods()[1]![1].expression).toContain("function (selector)");
    expect(probes.map((expression) => expression.split("})(").at(-1))).toEqual([
      '"#first")',
      '"#second")',
      '"#third")',
    ]);
    expect(authorize).toHaveBeenCalledTimes(3);
  } finally {
    turn.close();
  }
});

test("read-only workflow validates its program and reauthorizes each slice before reading", async () => {
  const { turn, authorize } = fixture();
  const call = (operation: string, extra: Record<string, unknown> = {}) =>
    turn.exec({
      actions: [{ action: "workflow", operation, tab_id: tabId, name: "guarded", ...extra }],
    });
  try {
    await turn.exec(open(false));
    authorize.mockClear();
    pipe.send.mockClear();
    for (const steps of [
      [{ step: "click", selector: "#danger" }],
      [
        {
          step: "repeat",
          max_iterations: 9,
          while: { test: "exists", selector: "main" },
          steps: [{ step: "page_info", save_as: "read" }],
        },
      ],
      [
        {
          step: "repeat",
          max_iterations: 8,
          while: { test: "exists", selector: "main" },
          steps: [
            {
              step: "repeat",
              max_iterations: 8,
              while: { test: "exists", selector: "main" },
              steps: [{ step: "page_info", save_as: "read" }],
            },
          ],
        },
      ],
    ])
      await expect(call("define", { steps })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(authorize).not.toHaveBeenCalled();
    expect(pipe.send).not.toHaveBeenCalled();
    await call("define", {
      steps: [
        {
          step: "if",
          when: { test: "not_exists", selector: "#hold" },
          on_true: [{ step: "page_info", save_as: "read" }],
        },
      ],
    });
    expect(pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toEqual([]);
    authorize.mockClear();
    waitFixture = () => false;
    const paused = await call("run", { max_steps: 1 });
    expect(JSON.parse(paused.text).results[0].value).toMatchObject({
      status: "paused",
      executed_steps: 1,
      results: {},
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        approval: expect.objectContaining({ capabilities: ["read"] }),
        computerTarget: expect.objectContaining({ id: tabId }),
      }),
      expect.any(AbortSignal),
    );
    loaderId = "different";
    const stale = await call("run");
    expect(JSON.parse(stale.text).results[0].value).toEqual({ name: "guarded", status: "missing" });
    expect(pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(
      1,
    );
    await call("define", { steps: [{ step: "page_info", save_as: "read" }] });
    authorize.mockRejectedValueOnce(new DesktopToolError("declined"));
    await expect(call("run")).rejects.toMatchObject({ code: "declined" });
    expect(pipe.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(
      1,
    );
    expect(pipe.send.mock.calls.filter(([method]) => method.startsWith("Input."))).toEqual([]);
  } finally {
    turn.close();
  }
});

test("a document change during page_info approval keeps Chrome for a fresh authorized read", async () => {
  const { turn, authorize } = fixture();
  try {
    await turn.exec(open());
    authorize.mockClear();
    pipe.send.mockClear();
    authorize.mockImplementationOnce(async () => {
      loaderId = "new-document";
    });
    await expect(turn.exec(observe)).rejects.toMatchObject({ code: "changed" });
    expect(pipe.send.mock.calls.some(([method]) => method === "Runtime.evaluate")).toBe(false);
    await expect(
      turn.exec({ actions: [{ action: "click", selector: "#submit" }] }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    expect(authorize).toHaveBeenCalledOnce();
    expect(JSON.parse((await turn.exec(observe)).text).success).toBe(true);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(pipe.send.mock.calls.some(([method]) => method.startsWith("Input."))).toBe(false);
  } finally {
    turn.close();
  }
});
