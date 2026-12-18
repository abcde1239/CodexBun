import {
  isMobileQuestion,
  isMobileQuestionAnswer,
  type MobileQuestion,
} from "@codexbun/mobile-protocol/chats";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { localBridge } from "../../src/desktop/loopback.ts";
import { operationCommits } from "../../src/desktop/operationCommits.ts";
import { sharedChats } from "../../src/chats/shares.ts";
import { digest, pairing } from "../../src/pairing/session.ts";
import { pairingApi } from "../../src/phone/http.ts";

const question: MobileQuestion = {
  id: crypto.randomUUID(),
  mode: "plan",
  questions: [
    {
      id: "target",
      header: "Target",
      question: "Which target should I use?",
      options: [{ label: "Current", description: "" }],
      allowOther: false,
    },
  ],
};
const field = question.questions[0];
const answer = { id: question.id, answers: { target: "Current" } };
const invalidAnswers = [
  { ...answer, id: "x".repeat(36) },
  { ...answer, decision: "accept" },
  { ...answer, permissionMode: "read-only" },
  { ...answer, answers: [] },
  { ...answer, answers: {} },
  { ...answer, answers: { " ": "valid" } },
  { ...answer, answers: { ["x".repeat(129)]: "valid" } },
  { ...answer, answers: { target: 123 } },
  { ...answer, answers: { target: "   " } },
  { ...answer, answers: { target: "x".repeat(4097) } },
  { ...answer, answers: Object.fromEntries(Array.from({ length: 13 }, (_, n) => [n, "yes"])) },
];

afterEach(() => vi.unstubAllGlobals());

describe("mobile question payloads", () => {
  it("validates the projected request with the desktop limits and rejects private or ambiguous fields", () => {
    expect(isMobileQuestion(question)).toBe(true);
    expect(isMobileQuestion({ ...question, permissionMode: "full-access" })).toBe(true);
    expect(
      isMobileQuestion({
        ...question,
        mode: "default",
        questions: [{ ...field, options: [], allowOther: true }],
      }),
    ).toBe(true);
    for (const invalid of [
      { ...question, id: "-".repeat(36) },
      { ...question, mode: "review" },
      { ...question, permissionMode: "admin" },
      { ...question, permissionMode: null },
      { ...question, turnId: "private" },
      { ...question, questions: [] },
      { ...question, questions: [field, field] },
      ...[
        { id: "x".repeat(129) },
        { header: "x".repeat(257) },
        { question: " " },
        { question: "x".repeat(4097) },
        { allowOther: "true" },
        { isSecret: true },
        { options: [] },
        {
          options: [
            { label: "A", description: "" },
            { label: "A", description: "duplicate" },
          ],
        },
        { options: [{ label: "x".repeat(257), description: "" }] },
        { options: [{ label: "A", description: "x".repeat(4097) }] },
        { options: [{ label: "A", description: "", value: "private" }] },
      ].map((override) => ({ ...question, questions: [{ ...field, ...override }] })),
    ]) {
      expect(isMobileQuestion(invalid)).toBe(false);
    }
  });

  it("accepts only a bounded map of own string answers and does not normalize them", () => {
    expect(isMobileQuestionAnswer(answer)).toBe(true);
    expect(isMobileQuestionAnswer({ ...answer, answers: { target: " A\n B " } })).toBe(true);
    expect(isMobileQuestionAnswer({ ...answer, answers: Object.create({ target: "A" }) })).toBe(
      false,
    );
    for (const invalid of invalidAnswers) expect(isMobileQuestionAnswer(invalid)).toBe(false);
  });
});

function readBridgeBody({ body }: RequestInit) {
  if (typeof body !== "string") throw new Error("Expected a JSON bridge body");
  return JSON.parse(body);
}

async function fixture() {
  const bearer = "a".repeat(43);
  const project = crypto.randomUUID();
  const key = "4".repeat(64);
  const policy = {
    readProjects: true,
    approveRequests: false,
    otherModes: false,
    allowFull: false,
    createProject: false,
    createThread: false,
  };
  const commits = operationCommits();
  const list = vi.fn(async (): Promise<unknown> => [question]);
  const dispatched = vi.fn((_payload: unknown) => Response.json({ answered: true }));
  const beforeCommit = vi.fn(async () => {});
  const loopback = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("http://127.0.0.1:8791/chat");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${key}`);
    const input = readBridgeBody(init);
    switch (input.action) {
      case "threads":
        return Response.json([{ id: "desktop-route", name: "Thread" }]);
      case "questions":
        return Response.json(await list());
      case "answerQuestion": {
        await beforeCommit();
        return commits.consume(input.ticket)
          ? dispatched(input)
          : new Response(null, { status: 409 });
      }
      default:
        return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal("fetch", loopback);
  const bridge = localBridge(key, undefined, commits);
  const chats = sharedChats(
    () => digest(bearer),
    bridge,
    () => policy.allowFull,
    () => policy,
  );
  const session = pairing("Desktop", "https://example.test", {
    get: () => digest(bearer),
    set() {},
    clear() {},
  });
  const http = pairingApi(
    session,
    () => {},
    Date.now,
    (req, token) => chats.http(req, token),
  );
  const call = (path: string, init?: RequestInit, token = bearer) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return http(new Request(`https://example.test/v1/${path}`, { ...init, headers }));
  };
  const { threads } = (await (await call(`projects/${project}/threads`)).json()) as {
    threads: { id: string }[];
  };
  const endpoint = `threads/${threads[0].id}/questions`;
  const read = (token?: string, query = "") => call(endpoint + query, undefined, token);
  const post = (body: unknown, type = "application/json", query = "") =>
    call(endpoint + query, {
      method: "POST",
      headers: { "content-type": type },
      body: JSON.stringify(body),
    });
  loopback.mockClear();
  return {
    chats,
    call,
    endpoint,
    read,
    post,
    policy,
    list,
    dispatched,
    loopback,
    beforeCommit,
    commits,
  };
}

describe("shared thread questions", () => {
  it("negotiates the same multi-answer question on GET and POST and never downgrades a multi-select", async () => {
    const { read, post, list, dispatched, loopback } = await fixture();
    const extended: MobileQuestion = {
      ...question,
      mode: "default",
      questions: [
        { ...field, allowOther: true, multiSelect: true, allowSkip: true },
        { ...field, id: "notes", options: [], allowOther: true, allowSkip: true },
      ],
    };
    list.mockResolvedValue([extended]);
    const query = "?placeholderVersion=1&questionVersion=2";
    const submission = { id: extended.id, answers: { target: ["Current", "Custom"], notes: null } };
    expect(await (await read(undefined, "?placeholderVersion=1")).json()).toEqual([]);
    expect(
      (await post({ id: extended.id, answers: { target: "Current", notes: "none" } })).status,
    ).toBe(409);
    expect((await post(submission)).status).toBe(400);
    expect(await (await read(undefined, query)).json()).toEqual([extended]);
    expect(
      (await post({ ...submission, answers: { target: ["Current"] } }, undefined, query)).status,
    ).toBe(400);
    expect(dispatched).not.toHaveBeenCalled();
    expect((await post(submission, undefined, query)).status).toBe(200);
    expect(dispatched).toHaveBeenCalledWith(expect.objectContaining({ text: submission.answers }));
    expect(loopback.mock.calls.slice(-4, -1).map(([, init]) => readBridgeBody(init))).toEqual(
      Array.from({ length: 3 }, () => ({ action: "questions", route: "desktop-route", text: "2" })),
    );
  });
  it("only permits the supported question query values on question reads and writes", async () => {
    const { call, endpoint, read, post, loopback } = await fixture();
    const query = "?questionVersion=2";
    for (const invalid of [
      "?questionVersion=1",
      "?placeholderVersion=2",
      "?questionVersion=",
      "?placeholderVersion",
      "?questionVersion=2&questionVersion=2",
      "?placeholderVersion=1&placeholderVersion=1",
      "?placeholderVersion=1&questionVersion=2&extra=1",
      "?questionVersion=2&before=1.2.00000000-0000-0000-0000-000000000000",
    ]) {
      expect((await read(undefined, invalid)).status).toBe(403);
      expect((await post(answer, undefined, invalid)).status).toBe(403);
    }
    expect((await call(endpoint + query, { method: "PATCH" })).status).toBe(403);
    expect((await call(endpoint.replace("/questions", "/history") + query)).status).toBe(403);
    expect((await call("threads/" + "-".repeat(36) + "/questions" + query)).status).toBe(403);
    expect(loopback).not.toHaveBeenCalled();
    expect(await (await read(undefined, query)).json()).toEqual([question]);
  });

  it("requests the versioned display hint only for opted-in reads", async () => {
    const { read, list, loopback } = await fixture();
    const hinted = {
      ...question,
      questions: [{ ...field, allowOther: true, placeholder: "Describe another environment" }],
    };
    list.mockResolvedValueOnce([hinted]);
    const response = await read(undefined, "?placeholderVersion=1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([hinted]);
    expect(readBridgeBody(loopback.mock.calls[0][1])).toEqual({
      action: "questions",
      route: "desktop-route",
      text: "1",
    });
    for (const placeholder of ["", "bad\nline", "x".repeat(121)]) {
      expect(
        isMobileQuestion({ ...hinted, questions: [{ ...hinted.questions[0], placeholder }] }),
      ).toBe(false);
    }
  });

  it("authorizes by the thread grant, forwards the exact bridge contract, and only returns a receipt", async () => {
    const { chats, read, post, dispatched, loopback, commits, policy } = await fixture();
    expect((await read("different-phone")).status).toBe(403);
    const listing = await read();
    expect(listing.status).toBe(200);
    expect(listing.headers.get("cache-control")).toBe("no-store");
    expect(await listing.json()).toEqual([question]);
    expect(readBridgeBody(loopback.mock.calls[0][1])).toEqual({
      action: "questions",
      route: "desktop-route",
    });
    dispatched.mockReturnValueOnce(Response.json({ answered: true, answers: answer.answers }));
    const receipt = await post(answer);
    expect(receipt.status).toBe(200);
    expect(receipt.headers.get("cache-control")).toBe("no-store");
    expect(await receipt.json()).toEqual({ answered: true });
    expect(dispatched).toHaveBeenCalledExactlyOnceWith({
      action: "answerQuestion",
      route: "desktop-route",
      op: answer.id,
      text: answer.answers,
      ticket: expect.any(String),
    });
    const { ticket } = dispatched.mock.calls[0][0] as { ticket: string };
    expect(commits.consume(ticket)).toBe(false);
    policy.readProjects = false;
    policy.approveRequests = true;
    expect((await read()).status).toBe(403);
    expect((await post(answer)).status).toBe(403);
    policy.readProjects = true;
    chats.clear();
    expect((await read()).status).toBe(404);
    expect((await post(answer)).status).toBe(404);
    expect(loopback.mock.calls.map(([, init]) => readBridgeBody(init).action)).toEqual([
      "questions",
      "questions",
      "answerQuestion",
    ]);
  });

  it("rejects malformed input before forwarding or exposing malformed desktop payloads", async () => {
    const { read, post, list, dispatched, loopback } = await fixture();
    expect((await post(answer, "text/plain")).status).toBe(415);
    for (const invalid of invalidAnswers) expect((await post(invalid)).status).toBe(400);
    expect(loopback).not.toHaveBeenCalled();
    expect(dispatched).not.toHaveBeenCalled();
    for (const value of [null, [{ ...question, answers: answer.answers }], [question, question]]) {
      list.mockResolvedValueOnce(value);
      const response = await read();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({});
    }
    expect((await post({ ...answer, id: crypto.randomUUID() })).status).toBe(409);
    list.mockResolvedValueOnce([{ ...question, permissionMode: "admin" }]);
    expect((await post(answer)).status).toBe(503);
    expect((await post({ ...answer, answers: { anotherField: "Current" } })).status).toBe(400);
    expect((await post({ ...answer, answers: { target: "Wrong option" } })).status).toBe(400);
    expect(dispatched).not.toHaveBeenCalled();
    dispatched.mockReturnValueOnce(new Response(null, { status: 409 }));
    expect((await post(answer)).status).toBe(409);
  });

  it("checks the matching live question's desktop permission on listing and every answer", async () => {
    const { read, post, list, policy, dispatched } = await fixture();
    const restricted = (["full-access", "request-approval", "auto-review"] as const).map(
      (permissionMode) => ({ ...question, id: crypto.randomUUID(), permissionMode }),
    );
    const [full, approval, auto] = restricted;
    list.mockResolvedValue([question, ...restricted]);
    expect(await (await read()).json()).toEqual([question]);
    for (const { id } of restricted) expect((await post({ ...answer, id })).status).toBe(403);
    expect(dispatched).not.toHaveBeenCalled();
    policy.approveRequests = true;
    expect((await post({ ...answer, id: approval.id })).status).toBe(403);
    policy.approveRequests = false;
    policy.otherModes = true;
    expect(await (await read()).json()).toEqual([question, approval, auto]);
    expect((await post({ ...answer, id: approval.id })).status).toBe(200);
    expect((await post({ ...answer, id: full.id })).status).toBe(403);
    policy.otherModes = false;
    policy.allowFull = true;
    expect(await (await read()).json()).toEqual([question, full]);
    expect((await post({ ...answer, id: full.id })).status).toBe(200);
    expect(dispatched).toHaveBeenCalledTimes(2);
  });

  it("rechecks the desktop mode against the current grant when the host consumes its ticket", async () => {
    const { read, post, list, policy, dispatched, beforeCommit } = await fixture();
    list.mockResolvedValue([{ ...question, permissionMode: "full-access" }]);
    policy.allowFull = true;
    expect(await (await read()).json()).toHaveLength(1);
    beforeCommit.mockImplementationOnce(async () => {
      policy.allowFull = false;
    });
    expect((await post(answer)).status).toBe(403);
    expect(beforeCommit).toHaveBeenCalledOnce();
    expect(dispatched).not.toHaveBeenCalled();
    expect(await (await read()).json()).toEqual([]);
  });

  it("rechecks revocation after reading and at the actual commit boundary", async () => {
    const { read, post, list, policy, dispatched, beforeCommit } = await fixture();
    list.mockImplementationOnce(async () => {
      policy.readProjects = false;
      return [question];
    });
    const listing = await read();
    expect(listing.status).toBe(403);
    expect(await listing.json()).toEqual({});
    policy.readProjects = true;
    beforeCommit.mockImplementationOnce(async () => {
      policy.readProjects = false;
    });
    expect((await post(answer)).status).toBe(403);
    expect(dispatched).not.toHaveBeenCalled();
  });
});

it("does not release answered activity if thread-read permission is missing or revoked in flight", async () => {
  const bearer = "paired-reader";
  const project = crypto.randomUUID();
  const policy = {
    readProjects: true,
    approveRequests: false,
    allowFull: false,
    otherModes: false,
    createProject: false,
    createThread: false,
  };
  const line = {
    role: "activity",
    kind: "tool",
    status: "completed",
    id: "1".repeat(24),
    text: "已回答问题",
    answeredQuestion: [{ question: "Which target?", answer: "Private answer" }],
  } as const;
  let delayTimeline = false;
  const blocked = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const streamReady = Promise.withResolvers<void>();
  const bridge = localBridge("e".repeat(64));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { action } = readBridgeBody(init);
      if (action === "threads") return Response.json([{ id: "private-route", name: "Thread" }]);
      if (action === "timeline") {
        if (delayTimeline) {
          reached.resolve();
          await blocked.promise;
        }
        return Response.json({ lines: [line] });
      }
      const confirmed = { status: "completed", reply: "", timeline: [line] };
      if (action !== "stream") return Response.json(confirmed);
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              encoder.encode(JSON.stringify({ status: "pending", reply: "" }) + "\n"),
            );
            await blocked.promise;
            controller.enqueue(encoder.encode(JSON.stringify(confirmed) + "\n"));
            controller.close();
          },
        }),
      );
    }),
  );
  const chats = sharedChats(
    () => digest(bearer),
    bridge,
    undefined,
    () => policy,
  );
  const get = (route: string, token = bearer) =>
    chats.http(new Request(`https://example.test/v1/${route}`), token);
  const { threads } = (await (await get(`projects/${project}/threads`)).json()) as {
    threads: { id: string }[];
  };
  const thread = `threads/${threads[0].id}`;
  const timeline = `${thread}/timeline`;
  const progress = `${thread}/operations/${"1".repeat(24)}`;
  expect(await (await get(timeline)).json()).toEqual({ lines: [line] });
  expect(await (await get(progress)).json()).toMatchObject({ timeline: [line] });
  expect((await get(timeline, "another-device")).status).toBe(403);
  const live = chats.live(bearer, threads[0].id)!;
  const emit = vi.fn(() => streamReady.resolve());
  const ended = expect(
    live.run("1".repeat(24), undefined, new AbortController().signal, emit),
  ).rejects.toThrow();
  await streamReady.promise;
  delayTimeline = true;
  const pending = get(timeline);
  await reached.promise;
  policy.readProjects = false;
  blocked.resolve();
  for (const response of [await pending, await get(timeline), await get(progress)]) {
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("Private answer");
  }
  await ended;
  expect(emit).toHaveBeenCalledExactlyOnceWith({ status: "pending", reply: "" });
  expect(chats.live(bearer, threads[0].id)).toBeUndefined();
});
