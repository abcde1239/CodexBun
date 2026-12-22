import { channel } from "node:diagnostics_channel";
import { expect, test, vi } from "vite-plus/test";
import {
  createDesktopToolTurn,
  prepareDesktopToolSpecs,
  unavailableDesktopTool,
  type DesktopToolResult,
} from "@host/codex/turns/desktopToolProtocol.ts";
import { createDesktopToolRegistration } from "@host/codex/turns/desktopToolRegistration.ts";
import {
  beginComputerApprovalTiming,
  createComputerTimings,
} from "@host/codex/turns/computerTimings.ts";
import {
  ComputerObservation,
  DesktopToolError,
  type DesktopTools,
} from "@host/platform/toolContract.ts";

const spec = {
  name: "list_projects",
  description: "List projects",
  inputSchema: { type: "object" },
};
const imageUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHUlEQVR4nGNwmuJIU8QwasGoBaMWjFowasFQsAAA2yUuHyr7uacAAAAASUVORK5CYII=";
const route = {
  threadId: "thread",
  turnId: "turn",
  namespace: null,
  tool: spec.name,
  arguments: {},
};

test("validates unique flat functions and rejects unsupported or excessive specs", () => {
  expect(prepareDesktopToolSpecs([spec])).toEqual([{ ...spec, type: "function" }]);
  expect(() => prepareDesktopToolSpecs([spec, spec])).toThrow("Invalid desktop tool spec");
  expect(() =>
    prepareDesktopToolSpecs([{ ...spec, inputSchema: { description: "x".repeat(16_385) } }]),
  ).toThrow("exceeds limits");
  const hidden = JSON.parse(JSON.stringify({ ...spec, deferLoading: true })) as typeof spec;
  expect(() => prepareDesktopToolSpecs([hidden])).toThrow("Invalid desktop tool spec");
});

test("rejects wrong owners and keeps duplicate validation on the registration snapshot", () => {
  const call = vi.fn<DesktopTools["call"]>();
  const register = (owners: { managementTools?: DesktopTools; computerTool?: DesktopTools }) =>
    createDesktopToolRegistration({ localChat: false, ephemeral: false, ...owners });
  for (const name of ["clarify", "computer_use", "browser_exec"]) {
    expect(() => register({ managementTools: { specs: [{ ...spec, name }], call } })).toThrow(
      "Invalid desktop tool owner",
    );
  }
  for (const specs of [[], [spec]]) {
    expect(() => register({ computerTool: { specs, call } })).toThrow("Invalid desktop tool owner");
  }
  const computerSpec = { ...spec, name: "computer_use" };
  const registration = register({ computerTool: { specs: [computerSpec, computerSpec], call } });
  expect(() => registration.snapshot(false, false)).toThrow("Invalid desktop tool spec");
  expect(call).not.toHaveBeenCalled();
});

test("does not register ephemeral computer or clarify tools but still validates owners", () => {
  const call = vi.fn<DesktopTools["call"]>();
  const options = { localChat: true, ephemeral: true };
  expect(() =>
    createDesktopToolRegistration({ ...options, managementTools: { specs: [spec], call } }),
  ).toThrow("Invalid desktop tool owner");
  expect(() =>
    createDesktopToolRegistration({ ...options, computerTool: { specs: [spec], call } }),
  ).toThrow("Invalid desktop tool owner");
  const registration = createDesktopToolRegistration({
    ...options,
    computerTool: { specs: [{ ...spec, name: "computer_use" }], call },
  });
  expect(registration.call).toBeUndefined();
  expect(registration.snapshot(true, false)).toMatchObject({
    desktopToolSpecs: [],
    computerToolNames: new Set(),
    registerClarify: false,
  });
  const review = createDesktopToolRegistration({ localChat: false, ephemeral: false });
  expect(review.snapshot(true, true)).toMatchObject({
    desktopToolSpecs: [],
    registerClarify: false,
  });
});

test("validates and serializes the same owner specs while routing to the live handler", async () => {
  const signal = new AbortController().signal;
  const managementCall = vi.fn<DesktopTools["call"]>(async () => "management");
  const computerCall = vi.fn<DesktopTools["call"]>(async () => "computer");
  const computerSpec = { ...spec, name: "browser_exec" };
  const readManagementSpecs = vi.fn().mockReturnValueOnce([spec]).mockReturnValue([computerSpec]);
  const readComputerSpecs = vi.fn().mockReturnValueOnce([computerSpec]).mockReturnValue([spec]);
  const managementTools: DesktopTools = {
    get specs() {
      return readManagementSpecs();
    },
    call: managementCall,
  };
  const computerTool: DesktopTools = {
    get specs() {
      return readComputerSpecs();
    },
    call: computerCall,
  };
  const registration = createDesktopToolRegistration({
    localChat: false,
    ephemeral: false,
    managementTools,
    computerTool,
  });
  const snapshot = registration.snapshot(true, false);
  expect(readManagementSpecs).toHaveBeenCalledTimes(1);
  expect(readComputerSpecs).toHaveBeenCalledTimes(1);
  expect(snapshot.desktopToolSpecs.map(({ name }) => name)).toEqual([
    spec.name,
    computerSpec.name,
    "clarify",
  ]);
  expect(snapshot.desktopToolNames).toEqual(new Set([spec.name, computerSpec.name]));
  expect(snapshot.managementToolNames).toEqual(new Set([spec.name]));
  expect(snapshot.computerToolNames).toEqual(new Set([computerSpec.name]));
  const currentCall = vi.fn<DesktopTools["call"]>(async () => "current management");
  managementTools.call = currentCall;
  const request = { threadId: route.threadId, turnId: route.turnId, callId: "call", arguments: {} };
  await expect(registration.call?.({ ...request, name: spec.name }, signal)).resolves.toBe(
    "current management",
  );
  await expect(registration.call?.({ ...request, name: computerSpec.name }, signal)).resolves.toBe(
    "computer",
  );
  expect(managementCall).not.toHaveBeenCalled();
});

test("exposes only curated failure details and never returns oversized or invalid results", async () => {
  const busy = new DesktopToolError("busy");
  busy.message = "private busy detail";
  const call = vi.fn<DesktopTools["call"]>();
  call.mockRejectedValueOnce(busy);
  call.mockRejectedValueOnce(
    Object.assign(new DesktopToolError("invalid_arguments"), {
      detail: "private diagnostic",
      message: "private argument value",
    }),
  );
  call.mockImplementationOnce(async (request) => {
    request.markDispatched?.();
    throw new Error("private exception");
  });
  call.mockResolvedValueOnce({ long: "a".repeat(16_385) });
  call.mockResolvedValueOnce({ invalid: Infinity });
  const session = createDesktopToolTurn(route.threadId, new Set([spec.name]), call);
  const signal = new AbortController().signal;
  session.bind(route.turnId);
  try {
    const run = (callId: string) => session.request({ ...route, callId }, signal);
    const response = {
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "The target is busy.",
        },
      ],
    };
    await expect(run("busy")).resolves.toEqual(response);
    await expect(run("busy")).resolves.toEqual(response);
    await expect(run("unknown-detail")).resolves.toEqual({
      success: false,
      contentItems: [{ type: "inputText", text: "Desktop tool arguments are invalid." }],
    });
    await expect(run("error")).resolves.toBe(unavailableDesktopTool);
    await expect(run("large")).resolves.toBe(unavailableDesktopTool);
    await expect(run("invalid")).resolves.toBe(unavailableDesktopTool);
    expect(call).toHaveBeenCalledTimes(5);
  } finally {
    session.close();
  }
});

test("an allowlisted argument detail cannot claim no dispatch after a browser action was dispatched", async () => {
  const session = createDesktopToolTurn(
    route.threadId,
    new Set(["browser_exec"]),
    async (request) => {
      request.markDispatched?.();
      throw new DesktopToolError("invalid_arguments", "extension_browser_binding");
    },
  );
  session.bind(route.turnId);
  try {
    await expect(
      session.request(
        { ...route, tool: "browser_exec", callId: "dispatched-argument-error" },
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      success: false,
      contentItems: [{ type: "inputText", text: "Desktop tool arguments are invalid." }],
    });
  } finally {
    session.close();
  }
});

const notDispatched = {
  success: false,
  contentItems: [{ type: "inputText", text: "The desktop tool call stopped before dispatch." }],
};
const effectUnknown = {
  success: false,
  contentItems: [
    {
      type: "inputText",
      text: "The desktop tool call stopped after dispatch; its effect is unknown.",
    },
  ],
};

test("reports pending capacity only after ownership and call identity checks, without replay", async () => {
  const release = Promise.withResolvers<object>();
  const call = vi.fn<DesktopTools["call"]>(() => release.promise);
  const session = createDesktopToolTurn(route.threadId, new Set([spec.name]), call);
  const signal = new AbortController().signal;
  const held = Array.from({ length: 8 }, (_, n) => ({ ...route, callId: `held-${n}` }));
  const rejected = { ...route, callId: "rejected" };
  const cancelledPending = new AbortController();
  const pending = held.map((request, n) =>
    session.request(request, n === held.length - 1 ? cancelledPending.signal : signal),
  );
  try {
    // The pre-bind queue is bounded, but has not established ownership.
    await expect(session.request(rejected, signal)).resolves.toBe(unavailableDesktopTool);
    expect(call).not.toHaveBeenCalled();
    session.bind(route.turnId);
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(held.length));
    cancelledPending.abort();
    // The cancelled handler has not settled and still occupies its execution slot.
    await expect(pending.at(-1)).resolves.toBe(unavailableDesktopTool);
    for (const patch of [{ threadId: "foreign" }, { turnId: "foreign" }])
      await expect(session.request({ ...rejected, ...patch }, signal)).resolves.toBe(
        unavailableDesktopTool,
      );
    await expect(session.request({ ...held[0], arguments: { other: true } }, signal)).resolves.toBe(
      unavailableDesktopTool,
    );
    const refusal = await session.request(rejected, signal);
    expect(refusal).toEqual({
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "The desktop tool call was not dispatched: the pending-call limit was reached.",
        },
      ],
    });
    const duplicate = session.request(held[0], signal);
    release.resolve({ ok: true });
    const results = await Promise.all(pending);
    await expect(duplicate).resolves.toBe(results[0]);
    await expect(session.request(rejected, signal)).resolves.toBe(refusal);
    await expect(
      session.request({ ...rejected, arguments: { other: true } }, signal),
    ).resolves.toBe(unavailableDesktopTool);
    expect(call).toHaveBeenCalledTimes(held.length);
  } finally {
    release.resolve({});
    session.close();
  }
});

test("a newly bound request cannot overtake a queued call with the same ID", async () => {
  const call = vi.fn<DesktopTools["call"]>(async ({ arguments: args }) => args);
  const session = createDesktopToolTurn(route.threadId, new Set([spec.name]), call);
  const signal = new AbortController().signal;
  const request = { ...route, callId: "early" };
  try {
    const queued = session.request(request, signal);
    session.bind(route.turnId);
    const later = session.request({ ...request, arguments: { conflict: true } }, signal);
    await expect(queued).resolves.toMatchObject({ success: true });
    await expect(later).resolves.toBe(unavailableDesktopTool);
    expect(call).toHaveBeenCalledTimes(1);
  } finally {
    session.close();
  }
});

test("reports capacity for only one overflow identity and keeps conflicts opaque", async () => {
  const call = vi.fn<DesktopTools["call"]>(async () => ({ ok: true }));
  const session = createDesktopToolTurn(route.threadId, new Set([spec.name]), call);
  const signal = new AbortController().signal;
  session.bind(route.turnId);
  try {
    for (let n = 0; n < 64; n++)
      expect((await session.request({ ...route, callId: `call-${n}` }, signal)).success).toBe(true);
    const overflow = { ...route, callId: "over-limit" };
    const refusal = await session.request(overflow, signal);
    expect(refusal).toEqual({
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "The desktop tool call was not dispatched: this turn reached its desktop tool call limit.",
        },
      ],
    });
    await expect(
      session.request({ ...overflow, arguments: { conflict: true } }, signal),
    ).resolves.toBe(unavailableDesktopTool);
    for (const callId of ["unknown-1", "unknown-2", "unknown-1"]) {
      await expect(session.request({ ...route, callId }, signal)).resolves.toBe(
        unavailableDesktopTool,
      );
    }
    await expect(session.request(overflow, signal)).resolves.toBe(refusal);
    await expect(session.request({ ...route, callId: "call-0" }, signal)).resolves.toMatchObject({
      success: true,
    });
    await expect(
      session.request({ ...route, callId: "call-0", arguments: { other: true } }, signal),
    ).resolves.toBe(unavailableDesktopTool);
    expect(call).toHaveBeenCalledTimes(64);
  } finally {
    session.close();
  }
});

test("cancellation during approval reports no dispatch, stays final, and cannot replay", async () => {
  const waiting = Promise.withResolvers<void>();
  const requestLifetime = new AbortController();
  const call = vi.fn<DesktopTools["call"]>(async (request, signal) => {
    request.enableDispatchTracking?.();
    const approval = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => approval.resolve(), { once: true });
    waiting.resolve();
    await approval.promise;
    // An abort listener may resume the handler before the caller receives its result.
    request.markDispatched?.();
    throw new DesktopToolError("declined");
  });
  const session = createDesktopToolTurn(route.threadId, new Set(["browser_exec"]), call);
  const request = { ...route, tool: "browser_exec", callId: "approval" };
  session.bind(route.turnId);
  try {
    const result = session.request(request, requestLifetime.signal);
    await waiting.promise;
    requestLifetime.abort();
    const cancelled = await result;
    expect(cancelled).toEqual(notDispatched);
    await expect(session.request(request, new AbortController().signal)).resolves.toBe(cancelled);
    expect(call).toHaveBeenCalledTimes(1);
  } finally {
    requestLifetime.abort();
    session.close();
  }
});

test.each([
  ["approval", notDispatched],
  ["opaque handoff", unavailableDesktopTool],
  ["tracked handoff", notDispatched],
  ["after dispatch", effectUnknown],
] as const)("uses only current dispatch evidence at %s", async (phase, expected) => {
  const reached = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<object>();
  const signal = new AbortController();
  const session = createDesktopToolTurn(route.threadId, new Set([spec.name]), async (request) => {
    const release = request.enableDispatchTracking?.();
    if (phase === "after dispatch") request.markDispatched?.();
    if (phase !== "approval" && release) release();
    if (phase === "tracked handoff") {
      request.enableDispatchTracking?.();
      // The old owner cannot release the replacement owner's tracking window.
      if (release) release();
    }
    reached.resolve();
    return finish.promise;
  });
  session.bind(route.turnId);
  try {
    const result = session.request({ ...route, callId: "tracking-scope" }, signal.signal);
    await reached.promise;
    signal.abort();
    await expect(result).resolves.toEqual(expected);
  } finally {
    finish.resolve({});
    session.close();
  }
});

test("an entered handler without tracking does not prove that dispatch never happened", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<object>();
  const requestLifetime = new AbortController();
  const session = createDesktopToolTurn(route.threadId, new Set(["computer_use"]), async () => {
    entered.resolve();
    return finish.promise;
  });
  session.bind(route.turnId);
  const request = { ...route, tool: "computer_use", callId: "opaque" };
  try {
    const result = session.request(request, requestLifetime.signal);
    await entered.promise;
    requestLifetime.abort("private reason");
    await expect(result).resolves.toBe(unavailableDesktopTool);
    await expect(session.request(request, new AbortController().signal)).resolves.toBe(
      unavailableDesktopTool,
    );
  } finally {
    finish.resolve({});
    session.close();
  }
});

test("dispatches both owned computer tools with image responses and rejects replay or a foreign identity", async () => {
  const names = new Set(["computer_use", "browser_exec"]);
  const call = vi.fn<DesktopTools["call"]>(
    async ({ name }) => new ComputerObservation(name, imageUrl),
  );
  const session = createDesktopToolTurn(route.threadId, names, call);
  const signal = new AbortController().signal;
  session.bind(route.turnId);
  try {
    for (const tool of names) {
      const request = { ...route, tool, callId: tool };
      const response = {
        success: true,
        contentItems: [
          { type: "inputText", text: tool },
          { type: "inputImage", imageUrl },
        ],
      };
      await expect(session.request(request, signal)).resolves.toEqual(response);
      await expect(session.request(request, signal)).resolves.toEqual(response);
      await expect(
        session.request({ ...request, arguments: { other: true } }, signal),
      ).resolves.toBe(unavailableDesktopTool);
      await expect(session.request({ ...request, namespace: "other" }, signal)).resolves.toBe(
        unavailableDesktopTool,
      );
      await expect(session.request({ ...request, turnId: "other" }, signal)).resolves.toBe(
        unavailableDesktopTool,
      );
      await expect(session.request({ ...request, threadId: "other" }, signal)).resolves.toBe(
        unavailableDesktopTool,
      );
    }
    for (const tool of ["browser_step", "daily_browser"])
      await expect(session.request({ ...route, tool, callId: tool }, signal)).resolves.toBe(
        unavailableDesktopTool,
      );
    expect(call.mock.calls.map(([request]) => request.name)).toEqual([...names]);
  } finally {
    session.close();
  }
});

function screenFixture() {
  const args = {
    key: "native:window:vision",
    image: imageUrl as string | undefined,
    recipient: { id: "model", label: "Model", sessionId: "connection" },
    recipientSignal: new AbortController().signal,
    switchWithoutImage: false,
    abandon: false,
    startedWaiting: false,
    fail: false,
  };
  let revision = 0;
  let serial = 0;
  const handler: DesktopTools["call"] = async (request, signal) => {
    request.enableDispatchTracking?.();
    request.computerRecipient = args.recipient;
    request.computerRecipientSignal = args.recipientSignal;
    const text = JSON.stringify(
      request.name === "computer_use"
        ? { elements: [{ index: ++revision, label: "Fresh control" }] }
        : {
            success: true,
            results: [
              {
                action: "capture_screenshot",
                value: { attached: !!args.image, tab_id: "original-tab" },
              },
              { action: "page_info", value: { text: `Fresh observation ${++revision}` } },
            ],
          },
    );
    if (args.fail) throw new DesktopToolError("computer_stopped");
    if (args.abandon)
      await new Promise<void>((_, reject) => {
        args.startedWaiting = true;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    return new ComputerObservation(
      text,
      args.image,
      args.switchWithoutImage ? "reset" : { key: args.key },
    );
  };
  const turn = () => {
    const session = createDesktopToolTurn(
      route.threadId,
      new Set(["computer_use", "browser_exec"]),
      handler,
    );
    session.bind(route.turnId);
    return session;
  };
  const original = turn();
  type Completion = (result: DesktopToolResult) => {
    threadId?: string;
    turnId?: string;
    item?: Record<string, unknown>;
  };
  type CaptureOptions = { tool?: string; signal?: AbortSignal; owner?: typeof original };
  async function capture({
    tool = "computer_use",
    signal = new AbortController().signal,
    owner = original,
  }: CaptureOptions = {}) {
    const callId = `capture-${++serial}`;
    const result = await owner.request({ ...route, tool, callId }, signal);
    return {
      result,
      confirm: (completion?: Completion) => {
        const patch = completion?.(result);
        owner.complete(patch?.threadId ?? route.threadId, patch?.turnId ?? route.turnId, {
          id: callId,
          type: "dynamicToolCall",
          status: "completed",
          tool,
          namespace: null,
          ...result,
          ...patch?.item,
        });
      },
    };
  }
  async function read({
    confirmed = true,
    completion,
    ...options
  }: CaptureOptions & { confirmed?: boolean; completion?: Completion } = {}) {
    const { result, confirm } = await capture(options);
    if (confirmed) confirm(completion);
    return result;
  }
  return { args, turn, read, capture };
}

test("omits only repeated delivered frames, preserves fresh controls, and periodically resends PNG", async () => {
  const { read } = screenFixture();
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  for (const index of [2, 3]) {
    const { contentItems } = await read();
    expect(contentItems).toHaveLength(1);
    expect(JSON.parse(contentItems[0].text)).toMatchObject({
      elements: [{ index, label: "Fresh control" }],
      screen_unchanged: true,
      screen_guidance: expect.stringContaining("Matching pixels do not verify any action"),
    });
  }
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
});

test("sends a changed PNG on the same target and uses it for the next comparison", async () => {
  const { read, args } = screenFixture();
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  const changed =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAIAAAD4YuoOAAAAHklEQVR4nGP4z8BAU0Rb00ctGLVg1IJRC0YtoBICAE7E/hC4KNCvAAAAAElFTkSuQmCC";
  args.image = changed;
  expect((await read()).contentItems[1]?.imageUrl).toBe(changed);
  expect((await read()).contentItems).toHaveLength(1);
  args.image = imageUrl;
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
});

test("the same bytes on another route, target, mode, recipient, or turn are a fresh image", async () => {
  const { read, args, turn } = screenFixture();
  await read();
  args.key = "dedicated:session:tab:document";
  expect((await read({ tool: "browser_exec" })).contentItems[1]?.imageUrl).toBe(imageUrl);
  const repeated = await read({ tool: "browser_exec" });
  expect(repeated.contentItems).toHaveLength(1);
  expect(JSON.parse(repeated.contentItems[0].text)).toMatchObject({
    screen_unchanged: true,
    results: [
      { action: "capture_screenshot", value: { attached: false, tab_id: "original-tab" } },
      { action: "page_info", value: { text: expect.stringContaining("Fresh observation") } },
    ],
  });
  for (const key of [
    "native:window:vision",
    "native:window:som",
    "native:other-window:som",
    "native:window:som",
  ]) {
    args.key = key;
    expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  }
  args.image = undefined;
  args.switchWithoutImage = true;
  await read();
  args.image = imageUrl;
  args.switchWithoutImage = false;
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  args.recipient = { ...args.recipient, sessionId: "different-connection" };
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  args.recipient = { ...args.recipient, id: "other-model" };
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  args.recipientSignal = new AbortController().signal;
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  expect((await read({ owner: turn() })).contentItems[1]?.imageUrl).toBe(imageUrl);
});

test("an unacknowledged, failed, or aborted result cannot establish a frame reference or consume its resend budget", async () => {
  const { read, args } = screenFixture();
  expect((await read({ confirmed: false })).contentItems[1]?.imageUrl).toBe(imageUrl);
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  args.key = "native:other:vision";
  args.fail = true;
  expect((await read()).success).toBe(false);
  args.fail = false;
  const aborted = new AbortController();
  args.abandon = true;
  const unfinished = read({ signal: aborted.signal });
  await vi.waitFor(() => expect(args.startedWaiting).toBe(true));
  aborted.abort();
  expect(await unfinished).toEqual(notDispatched);
  args.abandon = false;
  args.key = "native:window:vision";
  expect((await read()).contentItems).toHaveLength(1);
  expect((await read()).contentItems).toHaveLength(1);
  args.fail = true;
  expect((await read()).success).toBe(false);
  args.fail = false;
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
});

test("a late success and even its exact image echo cannot replace a dispatched abort receipt", async () => {
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<ComputerObservation>();
  const frame = new ComputerObservation("screen", imageUrl, { key: "window" });
  const call = vi.fn<DesktopTools["call"]>(async (request) => {
    request.computerRecipient = { id: "model", label: "Model", sessionId: "connection" };
    request.markDispatched?.();
    if (request.callId === "aborted") {
      started.resolve();
      return late.promise;
    }
    return frame;
  });
  const session = createDesktopToolTurn(route.threadId, new Set(["computer_use"]), call);
  const request = { ...route, tool: "computer_use", callId: "aborted" };
  const original = new AbortController();
  const waiter = new AbortController();
  const live = new AbortController().signal;
  session.bind(route.turnId);
  try {
    const result = session.request(request, original.signal);
    await started.promise;
    const duplicate = session.request(request, waiter.signal);
    waiter.abort();
    await expect(duplicate).resolves.toBe(unavailableDesktopTool);
    original.abort();
    const receipt = await result;
    expect(receipt).toEqual(effectUnknown);
    late.resolve(frame);
    await new Promise((resolve) => setTimeout(resolve, 0));
    session.complete(route.threadId, route.turnId, {
      type: "dynamicToolCall",
      id: request.callId,
      tool: request.tool,
      status: "completed",
      success: true,
      contentItems: [
        { type: "inputText", text: frame.text },
        { type: "inputImage", imageUrl },
      ],
    });
    await expect(session.request(request, live)).resolves.toBe(receipt);
    expect(
      (await session.request({ ...request, callId: "fresh" }, live)).contentItems[1]?.imageUrl,
    ).toBe(imageUrl);
    expect(call).toHaveBeenCalledTimes(2);
  } finally {
    late.resolve(frame);
    session.close();
  }
});

test("a normal response ends the request signal before its exact echo confirms the frame", async () => {
  const { capture, read } = screenFixture();
  const requestLifetime = new AbortController();
  const frame = await capture({ signal: requestLifetime.signal });
  expect(frame.result.contentItems[1]?.imageUrl).toBe(imageUrl);
  requestLifetime.abort();
  frame.confirm();
  expect((await read()).contentItems).toHaveLength(1);
});

test("a late echo cannot replace a newer confirmed frame for another target", async () => {
  const { args, capture, read } = screenFixture();
  const earlier = await capture();
  expect(earlier.result.contentItems[1]?.imageUrl).toBe(imageUrl);
  args.key = "native:other-window:vision";
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  earlier.confirm();
  expect((await read()).contentItems).toHaveLength(1);
});

test("only the matching successful completed item with the exact result can confirm an image", async () => {
  const { read } = screenFixture();
  const invalidCompletions = [
    () => ({ threadId: "different-thread" }),
    () => ({ turnId: "different-turn" }),
    () => ({ item: { id: "different-call" } }),
    () => ({ item: { namespace: "different-namespace" } }),
    () => ({ item: { tool: "browser_exec" } }),
    () => ({ item: { status: "inProgress" } }),
    () => ({ item: { success: false } }),
    (result: DesktopToolResult) => ({ item: { contentItems: result.contentItems.slice(0, 1) } }),
    (result: DesktopToolResult) => ({
      item: { contentItems: [{ type: "inputText", text: "different" }, result.contentItems[1]] },
    }),
  ];
  for (const completion of invalidCompletions)
    expect((await read({ completion })).contentItems[1]?.imageUrl).toBe(imageUrl);
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
  expect((await read({ confirmed: false })).contentItems).toHaveLength(1);
  expect((await read()).contentItems[1]?.imageUrl).toBe(imageUrl);
});

test("reports owned tool round trips, scoped approval timing, and actual duplicate requests without payloads", async () => {
  const diagnostics = channel("codexbun.computer.timings");
  const events: unknown[] = [];
  const collect = (event: unknown) => events.push(event);
  diagnostics.subscribe(collect);
  try {
    const timings = createComputerTimings()!;
    const call = vi.fn<DesktopTools["call"]>(async ({ name }) => {
      if (name === "clarify") return JSON.stringify({ answer: "private answer" });
      const end = beginComputerApprovalTiming();
      expect(end).toBeDefined();
      await Promise.resolve();
      end?.();
      end?.();
      return new ComputerObservation("private OCR", imageUrl);
    });
    const session = createDesktopToolTurn(
      route.threadId,
      new Set(["computer_use", "clarify"]),
      call,
      timings,
    );
    try {
      const signal = new AbortController().signal;
      const capture = {
        ...route,
        tool: "computer_use",
        callId: "private call",
        arguments: { app: "private app" },
      };
      timings.start();
      timings.noteNotification("foreign turn", "item");
      expect(events).toHaveLength(1);
      timings.noteNotification(route.turnId, "turn");
      timings.noteNotification(route.turnId, "item");
      const earlyCall = session.request(capture, signal);
      timings.bind(route.turnId);
      session.bind(route.turnId);
      await expect(earlyCall).resolves.toMatchObject({ success: true });
      await session.request(capture, signal);
      await session.request({ ...capture, arguments: {} }, signal);
      await session.request({ ...route, tool: "clarify", callId: "private question" }, signal);
      expect(call).toHaveBeenCalledTimes(2);
    } finally {
      session.close();
      timings.close();
    }
    expect(events).toEqual([
      expect.objectContaining({ phase: "start", sinceStartMs: 0 }),
      expect.objectContaining({ phase: "first_notification", sinceStartMs: expect.any(Number) }),
      expect.objectContaining({
        phase: "first_item_notification",
        sinceStartMs: expect.any(Number),
      }),
      expect.objectContaining({ phase: "tool_request", tool: "computer_use", call: 1 }),
      expect.objectContaining({
        phase: "approval",
        tool: "computer_use",
        call: 1,
        elapsedMs: expect.any(Number),
      }),
      expect.objectContaining({
        phase: "tool_result",
        tool: "computer_use",
        call: 1,
        outcome: "returned",
        images: 1,
        omittedImage: false,
        textBytes: 11,
      }),
      expect.objectContaining({ phase: "duplicate_request", tool: "computer_use", call: 1 }),
      expect.objectContaining({
        phase: "tool_request",
        tool: "clarify",
        call: 2,
        sincePreviousResultMs: expect.any(Number),
      }),
      expect.objectContaining({
        phase: "tool_result",
        tool: "clarify",
        call: 2,
        images: 0,
        outcome: "returned",
      }),
      expect.objectContaining({ phase: "finish" }),
    ]);
    expect(JSON.stringify(events)).not.toMatch(/private|foreign|data:image|threadId|turnId/);
  } finally {
    diagnostics.unsubscribe(collect);
  }
});

test("preserves exact native image and indexed controls while collapsing redundant visual labels", async () => {
  const control = { index: 11, role: "button", label: "Play", frame: [5, 9, 80, 22] };
  const unindexed = { role: "heading", label: "Playlist" };
  const differentRole = { role: "caption", label: "Play" };
  const handler: DesktopTools["call"] = async () =>
    new ComputerObservation(
      JSON.stringify({
        mode: "som",
        elements: [control, { ...control, index: 12 }],
        observations: [{ role: "button", label: "Play" }, unindexed, differentRole, unindexed],
      }),
      imageUrl,
    );
  const session = createDesktopToolTurn(route.threadId, new Set(["computer_use"]), handler);
  session.bind(route.turnId);
  try {
    const result = await session.request(
      { ...route, callId: "capture", tool: "computer_use" },
      new AbortController().signal,
    );
    expect(result.contentItems[1]?.imageUrl).toBe(imageUrl);
    expect(JSON.parse(result.contentItems[0].text)).toEqual({
      mode: "som",
      elements: [control, { ...control, index: 12 }],
      observations: [unindexed, differentRole],
    });
  } finally {
    session.close();
  }
});

test("computer execution budget excludes human approval but resumes with only unused time", async () => {
  vi.useFakeTimers();
  const resume = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const session = createDesktopToolTurn(
    route.threadId,
    new Set(["browser_exec"]),
    async (request, signal) => {
      request.enableDispatchTracking?.();
      await new Promise((resolve) => setTimeout(resolve, 30000));
      const end = beginComputerApprovalTiming();
      waiting.resolve();
      await resume.promise;
      end?.();
      end?.();
      request.markDispatched?.();
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return {};
    },
  );
  try {
    session.bind(route.turnId);
    let settled = false;
    const result = session
      .request({ ...route, tool: "browser_exec", callId: "budget" }, new AbortController().signal)
      .then((value) => {
        settled = true;
        return value;
      });
    await vi.advanceTimersByTimeAsync(30000);
    await waiting.promise;
    await vi.advanceTimersByTimeAsync(180000);
    expect(settled).toBe(false);
    resume.resolve();
    await vi.advanceTimersByTimeAsync(89999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(effectUnknown);
  } finally {
    session.close();
    vi.useRealTimers();
  }
});
