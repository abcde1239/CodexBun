import { expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createComputerActionReviewer } from "@host/codex/turns/computerActionReview.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const identity = {
  provider: "openai",
  actorModel: "actor-model",
  actorRecipient: "OpenAI · actor-model",
  endpoint: "https://api.openai.com/v1",
  accountType: "chatgpt" as const,
};
const input = {
  target: "Windows · Calculator",
  command: '{"action":"capture","mode":"ax"}',
  capabilities: ["read"] as const,
  userInstruction: "Read Calculator",
};
function fixture(
  opts: {
    configuredReviewModel?: string;
    result?: "allow" | "deny" | "uncertain";
    failure?:
      | "nonce"
      | "turn"
      | "tool"
      | "model"
      | "endpoint"
      | "interrupt"
      | "duplicates"
      | "unsubscribe"
      | "transport";
  } = {},
) {
  const open = vi.mocked(openAppServer);
  const close = vi.fn(async () => {});
  let currentThread: string;
  let nextThread = 0;
  const revalidate = vi.fn(async () => true);
  let notify: ((packet: Packet) => void) | undefined;
  const abort = new AbortController();
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "account/read") return { account: { type: "chatgpt" } };
    if (method === "thread/unsubscribe") {
      if (opts.failure === "unsubscribe") throw new Error("disconnected during cleanup");
      return { status: "unsubscribed" };
    }
    if (method === "thread/start") {
      currentThread = `isolated-thread-${++nextThread}`;
      return {
        thread: {
          id: currentThread,
          ephemeral: true,
          environments: [],
          turns: [],
          model: params.model,
          modelProvider: "openai",
        },
        model: opts.failure === "model" ? "different" : params.model,
        modelProvider: "openai",
        runtimeWorkspaceRoots: [],
        instructionSources: [],
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandbox: { type: "readOnly", networkAccess: false },
      };
    }
    if (method === "turn/start") {
      const { reviewId } = JSON.parse((params.input as { text: string }[])[0].text);
      const base = { threadId: currentThread, turnId: "review-turn" };
      if (opts.failure === "transport") throw new Error("disconnected");
      if (opts.failure === "interrupt") abort.abort();
      if (opts.failure === "tool")
        notify?.({
          method: "item/started",
          params: { ...base, item: { type: "commandExecution" } },
        });
      const final = {
        method: "item/completed",
        params: {
          ...base,
          item: {
            type: "agentMessage",
            phase: "final_answer",
            text: JSON.stringify({
              reviewId: opts.failure === "nonce" ? "stale" : reviewId,
              decision: opts.result ?? "allow",
            }),
          },
        },
      };
      notify?.(final);
      if (opts.failure === "duplicates") notify?.(final);
      notify?.({
        method: "turn/completed",
        params: { threadId: base.threadId, turn: { id: base.turnId, status: "completed" } },
      });
      return { turn: { id: opts.failure === "turn" ? "other-turn" : base.turnId } };
    }
    throw new Error("unexpected request");
  });
  open.mockImplementationOnce(async ({ onNotification }) => {
    notify = onNotification;
    return {
      request,
      close,
      configuredReviewModel: opts.configuredReviewModel,
      revalidateComputerReviewer: revalidate,
      reviewIsolationConfig: { mcp_servers: {}, plugins: {} },
      computerProvider: () => ({
        endpoint: opts.failure === "endpoint" ? "https://different.test/v1" : identity.endpoint,
        native: true,
      }),
    };
  });
  return { request, close, revalidate, signal: abort.signal };
}

test("independent review uses the configured model and sends only the exact bounded proposal", async () => {
  const { request, close, signal } = fixture({ configuredReviewModel: "review-model" });
  const reviewer = createComputerActionReviewer({
    ...identity,
    configuredReviewModel: "review-model",
  })!;
  expect(reviewer.label).toContain("review-model（CodexBun 独立审核 · review_model）");
  expect(await reviewer.review(input, signal)).toBe("allow");
  expect(request).toHaveBeenCalledWith(
    "thread/start",
    expect.objectContaining({
      model: "review-model",
      modelProvider: "openai",
      ephemeral: true,
      sandbox: "read-only",
      dynamicTools: [],
      environments: [],
    }),
  );
  const args = request.mock.calls[2][1];
  expect(JSON.parse((args.input as { text: string }[])[0].text)).toEqual({
    ...input,
    reviewId: expect.any(String),
  });
  expect(args.outputSchema).toMatchObject({
    additionalProperties: false,
    required: ["reviewId", "decision"],
  });
  expect(close).toHaveBeenCalledOnce();
});

test.each(["deny", "uncertain"] as const)(
  "preserves an explicit %s decision from the session-model reviewer",
  async (result) => {
    const { request, signal } = fixture({ result });
    const reviewer = createComputerActionReviewer(identity)!;
    expect(reviewer.label).toContain("沿用会话模型");
    expect(await reviewer.review(input, signal)).toBe(result);
    expect(request).toHaveBeenCalledWith(
      "thread/start",
      expect.objectContaining({ model: identity.actorModel }),
    );
  },
);

test.each([
  "nonce",
  "turn",
  "tool",
  "model",
  "endpoint",
  "interrupt",
  "duplicates",
  "transport",
] as const)(
  "review is unavailable after %s failure, even when an allow result was received",
  async (failure) => {
    const { request, close, signal } = fixture({ failure });
    const reviewer = createComputerActionReviewer(identity)!;
    expect(await reviewer.review(input, signal)).toBe("unavailable");
    if (failure === "endpoint" || failure === "model")
      expect(request.mock.calls.map(([method]) => method)).not.toContain("turn/start");
    expect(close).toHaveBeenCalledOnce();
  },
);

test("reuses one connection in the owning turn with fresh threads and current routing", async () => {
  const owner = new AbortController();
  const { request, close, revalidate } = fixture();
  const reviewer = createComputerActionReviewer(identity, undefined, owner.signal)!;
  const firstAction = new AbortController();
  try {
    expect(await reviewer.review(input, firstAction.signal)).toBe("allow");
    firstAction.abort();
    expect(close).not.toHaveBeenCalled();
    expect(await reviewer.review(input, AbortSignal.timeout(1000))).toBe("allow");
    expect(revalidate).toHaveBeenCalledOnce();
    expect(request.mock.calls.filter(([method]) => method === "thread/unsubscribe")).toEqual([
      ["thread/unsubscribe", { threadId: "isolated-thread-1" }],
      ["thread/unsubscribe", { threadId: "isolated-thread-2" }],
    ]);
    revalidate.mockResolvedValueOnce(false);
    expect(await reviewer.review(input, AbortSignal.timeout(1000))).toBe("unavailable");
    expect(request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(2);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    owner.abort();
    await reviewer.close();
  }
  expect(await reviewer.review(input, AbortSignal.timeout(1000))).toBe("unavailable");
});

test("does not turn an explicit denial into a manual fallback if unsubscribe fails", async () => {
  const owner = new AbortController();
  const { close, signal } = fixture({ result: "deny", failure: "unsubscribe" });
  const reviewer = createComputerActionReviewer(identity, undefined, owner.signal)!;
  try {
    expect(await reviewer.review(input, signal)).toBe("deny");
    expect(close).toHaveBeenCalledOnce();
  } finally {
    owner.abort();
    await reviewer.close();
  }
});
