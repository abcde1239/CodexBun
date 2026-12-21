import { it, expect, vi } from "vite-plus/test";
import { sharedChats } from "../../src/chats/shares.ts";
import { digest, pairing } from "../../src/pairing/session.ts";
import { pairingApi } from "../../src/phone/http.ts";
import { notificationFormatHeader } from "@codexbun/mobile-protocol/notifications";
import {
  computerApprovalVersionHeader,
  computerApprovalSessionVersionHeader,
  computerApprovalWireVersion,
} from "@codexbun/mobile-protocol/computerApproval";
import type { MobileApproval, ThreadTimeline } from "@codexbun/mobile-protocol/chats";
import {
  mobileChatAttachmentMaxFileBytes,
  sendNotDispatched,
  sendRejectionHeader,
} from "@codexbun/mobile-protocol/chats";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";

it("requires attachment support and enforces limits within the device's authorized message route", async () => {
  const token = "paired-device";
  const otherToken = "other-device";
  let device = digest(token);
  const project = crypto.randomUUID();
  const send = vi.fn(async () => ({ status: "pending" as const, reply: "" }));
  const attachmentsAvailable = vi.fn(async () => true);
  let shared = true;
  const chats = sharedChats(() => device, {
    attachmentsAvailable,
    models: async () => [],
    projects: async () => [{ id: project, name: "Project" }],
    threads: async () => (shared ? [{ id: "private-thread", name: "Thread" }] : []),
    stream: vi.fn(),
    history: vi.fn(),
    progress: vi.fn(),
    send,
  });
  const call = (path: string, bearer: string, body?: object) =>
    chats.http(
      new Request(`https://example.test/v1/${path}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body),
      }),
      bearer,
    );
  const directory = async (bearer: string) => {
    const result = (await (await call(`projects/${project}/threads`, bearer)).json()) as {
      threads: { id: string }[];
    };
    return result.threads[0].id;
  };
  const route = await directory(token);
  expect(await (await call("catalog", token)).json()).toMatchObject({ attachments: true });
  const target = `threads/${route}/messages`;
  const op = "attachment-operation";
  const note = { name: "notes.txt", mimeType: "text/plain", base64: "YQ==" };
  const options = { permissionMode: "read-only", attachments: [note] };
  const payload = { op, text: "", options };
  const tooLarge = Buffer.alloc(mobileChatAttachmentMaxFileBytes + 1).toString("base64");
  for (const entry of [
    { ...note, name: "../secret.txt" },
    { ...note, base64: tooLarge },
    { ...note, base64: "Y=== " },
  ]) {
    const response = await call(target, token, {
      ...payload,
      options: { ...options, attachments: [entry] },
    });
    expect(response.status).toBe(400);
    expect(response.headers.get(sendRejectionHeader)).toBe(sendNotDispatched);
  }
  attachmentsAvailable.mockResolvedValueOnce(false);
  expect((await call(target, token, payload)).headers.get(sendRejectionHeader)).toBe(
    sendNotDispatched,
  );
  expect(send).not.toHaveBeenCalled();
  expect((await call(target, token, payload)).status).toBe(200);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "private-thread",
    digest(`${route}:${op}`),
    "",
    options,
  );

  const chunks = `threads/${route}/attachment-chunks`;
  const encoded = JSON.stringify([note]);
  const ack = (await (
    await call(chunks, token, { op, offset: 0, chunk: encoded.slice(0, 10) })
  ).json()) as { id: string; offset: number };
  expect(ack.offset).toBe(10);
  expect((await call(chunks, token, { ...ack, op, offset: 11, chunk: "x" })).status).toBe(400);
  expect((await call(chunks, otherToken, { ...ack, op, chunk: "x" })).ok).toBe(false);
  expect((await call(chunks, token, { ...ack, op, chunk: encoded.slice(10) })).status).toBe(200);
  const staged = { op, text: "", options: { permissionMode: "read-only" }, uploadId: ack.id };
  expect((await call(target, token, { ...staged, op: "different-operation" })).status).toBe(400);
  expect(send).toHaveBeenCalledTimes(1);
  expect((await call(target, token, staged)).status).toBe(200);
  expect(send).toHaveBeenLastCalledWith("private-thread", digest(`${route}:${op}`), "", options);
  expect((await call(target, token, staged)).status).toBe(400);
  expect(send).toHaveBeenCalledTimes(2);
  for (const suffix of ["1", "2"])
    expect((await call(chunks, token, { op: op + suffix, offset: 0, chunk: "[" })).status).toBe(
      200,
    );
  shared = false;
  expect(await (await call(`projects/${project}/threads`, token)).json()).toEqual({ threads: [] });
  shared = true;
  const restored = await directory(token);
  expect(
    (await call(`threads/${restored}/attachment-chunks`, token, { op, offset: 0, chunk: "[" }))
      .status,
  ).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
  device = digest(otherToken);
  const otherRoute = await directory(otherToken);
  expect(otherRoute).not.toBe(route);
  expect((await call(target, otherToken, payload)).status).toBe(404);
  expect((await call(`threads/${otherRoute}/messages`, otherToken, payload)).status).toBe(200);
  expect(send).toHaveBeenLastCalledWith(
    "private-thread",
    digest(`${otherRoute}:${op}`),
    "",
    options,
  );
  attachmentsAvailable.mockRejectedValueOnce(Error("older desktop"));
  expect(await (await call("catalog", otherToken)).json()).toEqual({
    models: [],
    allowFull: false,
  });
});
it("ignores a late directory and rechecks the grant before steering a live operation", async () => {
  const project = crypto.randomUUID(),
    token = "phone",
    rows = [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ];
  const threads = vi.fn(async () => rows);
  const control = vi.fn(async () => ({ accepted: true as const }));
  const chats = sharedChats(() => digest(token), {
    threads,
    control,
    stream: vi.fn(),
    projects: vi.fn(),
    history: vi.fn(),
    send: vi.fn(),
    progress: vi.fn(),
  });
  const url = "https://example.test/v1/projects/" + project + "/threads";
  const list = () => chats.http(new Request(url), token);
  const {
    threads: [a],
  } = (await (await list()).json()) as { threads: { id: string }[] };
  const old = Promise.withResolvers<typeof rows>();
  threads.mockReturnValueOnce(old.promise);
  const stale = list();
  expect((await list()).status).toBe(200);
  old.resolve(rows.slice(1));
  expect((await stale).status).toBe(503);
  expect(chats.live(token, a.id)?.authorized()).toBe(true);
  const op = "operation-0000001";
  const send = (mode: string) =>
    chats.http(
      new Request("https://example.test/v1/threads/" + a.id + "/operations/" + op, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "control-action-00001",
          mode,
          action: "steer",
          text: "continue",
        }),
      }),
      token,
    );
  expect((await send("full-access")).status).toBe(403);
  expect((await send("read-only")).status).toBe(200);
  expect(control).toHaveBeenCalledExactlyOnceWith(
    "a",
    digest(a.id + ":" + op),
    expect.objectContaining({ action: "steer" }),
  );
  chats.clear();
  expect((await send("read-only")).status).toBe(404);
});

it("stops quiet streams only when their thread or project leaves the directory", async () => {
  const project = crypto.randomUUID();
  const threads = vi.fn(async () => [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ]);
  const chats = sharedChats(() => digest("phone"), {
    projects: async () => [],
    threads,
    stream: vi.fn(),
    history: vi.fn(),
    send: vi.fn(),
    progress: vi.fn(),
  });
  const read = (path: string) =>
    chats.http(new Request("https://example.test/v1/projects" + path), "phone");
  const path = `/${project}/threads`;
  const { threads: rows } = (await (await read(path)).json()) as { threads: { id: string }[] };
  const [a, b] = rows.map(({ id }) => {
    const stop = vi.fn();
    chats.live("phone", id)!.attach(stop);
    return stop;
  });
  threads.mockResolvedValue([{ id: "b", name: "B" }]);
  expect((await read(path)).status).toBe(200);
  expect(a).toHaveBeenCalledOnce();
  expect(b).not.toHaveBeenCalled();
  expect((await read("")).status).toBe(200);
  expect(b).toHaveBeenCalledOnce();
  chats.clear();
  expect(a).toHaveBeenCalledOnce();
  expect(b).toHaveBeenCalledOnce();
});

it("sets a new notification baseline for every grant and rejects a response racing revoke", async () => {
  const instance = crypto.randomUUID(),
    bearer = "a".repeat(43);
  const snapshot = (latest: number) => ({
    instance,
    latest,
    events: [{ sequence: latest, status: "completed" as const }],
  });
  const notifications = vi.fn(async () => snapshot(1));
  const chats = sharedChats(() => digest(bearer), {
    notifications,
    stream: vi.fn(),
    projects: vi.fn(),
    threads: vi.fn(),
    history: vi.fn(),
    send: vi.fn(),
    progress: vi.fn(),
  });
  const session = pairing("PC", "https://example.test", {
    get: () => digest(bearer),
    set: vi.fn(),
    clear: vi.fn(),
  });
  const api = pairingApi(session, vi.fn(), Date.now, (request, token) =>
    chats.http(request, token),
  );
  const read = (token = bearer, extended = true) =>
    api(
      new Request("https://example.test/v1/notifications", {
        headers: {
          authorization: "Bearer " + token,
          ...(extended && { [notificationFormatHeader]: "events" }),
        },
      }),
    );
  expect((await read("other")).status).toBe(403);
  expect(notifications).not.toHaveBeenCalled();
  expect(await (await read()).json()).toEqual({ instance, latest: 1, events: [] });
  expect(notifications).toHaveBeenLastCalledWith(true);
  notifications.mockResolvedValue(snapshot(2));
  expect(await (await read(bearer, false)).json()).toEqual(snapshot(2));
  expect(notifications).toHaveBeenLastCalledWith(false);
  const pending = read();
  chats.clear();
  expect((await pending).status).toBe(403);
  expect(await (await read()).json()).toEqual({ instance, latest: 2, events: [] });
});
it("automatic directory after binding, opaque routes, scoped send and in-flight revoke", async () => {
  const token = "device-key",
    origin = "https://example.test";
  const project = crypto.randomUUID(),
    empty = crypto.randomUUID();
  let device = digest(token);
  let done: (value: { lines: [] }) => void = () => {};
  const bridge = {
    stream: vi.fn(async () => {}),
    resources: vi.fn(async () => ({ references: [], partial: false })),
    filePreview: vi.fn(async () => ({ relativePath: "notes.md", text: "notes" })),
    projects: async () => [
      { id: project, name: "Example" },
      { id: empty, name: "Empty" },
    ],
    threads: async (id: string) =>
      id === project ? [{ id: "private-session", name: "Hello" }] : [],
    history: () =>
      new Promise<{ lines: [] }>((r) => {
        done = r;
      }),
    send: vi.fn(async () => ({ status: "pending" as const, reply: "" })),
    progress: async () => ({ status: "completed" as const, reply: "ok" }),
  };
  const chats = sharedChats(() => device, bridge);
  const call = (path: string, body?: object) =>
    chats.http(
      new Request(origin + path, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }),
      token,
    );
  expect(await (await call("/v1/projects")).json()).toEqual({
    projects: [
      { id: project, name: "Example", threads: [] },
      { id: empty, name: "Empty", threads: [] },
    ],
  });
  expect(await (await call(`/v1/projects/${empty}/threads`)).json()).toEqual({ threads: [] });
  const url = `/v1/projects/${project}/threads`;
  const payload = (await (await call(url)).json()) as { threads: { id: string }[] };
  const key = payload.threads[0].id;
  expect(key).not.toBe("private-session");
  expect(await (await call(url)).json()).toEqual(payload);
  const base = `/v1/threads/${key}/`;
  const linked = { ticket: crypto.randomUUID(), href: "notes.md" };
  expect(await (await call(base + "file-preview", linked)).json()).toEqual({
    relativePath: "notes.md",
    text: "notes",
  });
  expect(bridge.filePreview).toHaveBeenCalledExactlyOnceWith(
    "private-session",
    linked.ticket,
    linked.href,
  );
  expect(await (await call(base + "resources/apps")).json()).toEqual({
    references: [],
    partial: false,
  });
  expect(bridge.resources).toHaveBeenCalledExactlyOnceWith("private-session", "apps");
  expect(
    (
      await call(base + "messages", {
        op: "operation-number-1",
        text: "hey",
        permissionMode: "full-access",
      })
    ).status,
  ).toBe(400);
  expect((await call(base + "messages", { op: "operation-number-1", text: "hey" })).status).toBe(
    200,
  );
  expect(bridge.send).toHaveBeenCalledWith(
    "private-session",
    digest(key + ":operation-number-1"),
    "hey",
  );
  const pending = call(base + "history");
  chats.clear();
  done({ lines: [] });
  expect((await pending).status).toBe(403);
  expect((await call(base + "history")).status).toBe(404);
  expect((await call(base + "file-preview", linked)).status).toBe(404);
  const restarted = sharedChats(() => device, bridge);
  expect(restarted.live(token, key)).toBeUndefined();
  expect(await (await restarted.http(new Request(origin + url), token)).json()).toEqual(payload);
  expect(restarted.live(token, key)?.authorized()).toBe(true);
  await call(url);
  device = digest("new-device");
  expect(restarted.live(token, key)).toBeUndefined();
  expect((await call("/v1/projects")).status).toBe(403);
  expect((await chats.http(new Request(origin + base + "history"), "new-device")).status).toBe(404);
});

it("marks pre-forward validation and permission denials and leaves a late 403 ambiguous", async () => {
  const project = crypto.randomUUID();
  const token = "a".repeat(43);
  const origin = "https://example.test";
  let device: string | undefined = digest(token);
  const send = vi.fn<Parameters<typeof sharedChats>[1]["send"]>(async () => ({
    status: "pending",
    reply: "",
  }));
  const stream = vi.fn();
  const chats = sharedChats(() => device, {
    threads: async () => [{ id: "route", name: "A" }],
    stream,
    projects: vi.fn(),
    history: vi.fn(),
    send,
    progress: vi.fn(),
  });
  const session = pairing("PC", origin, {
    get: () => device,
    set: vi.fn(),
    clear: vi.fn(),
  });
  const api = pairingApi(session, vi.fn(), Date.now, (request, bearer) =>
    chats.http(request, bearer),
  );
  const request = (path: string, body?: string, mime = "application/json") =>
    api(
      new Request(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: "Bearer " + token,
          [protocolHeader]: protocolRange,
          "content-type": mime,
        },
        body,
      }),
    );
  const {
    threads: [thread],
  } = (await (await request(`/v1/projects/${project}/threads`)).json()) as {
    threads: { id: string }[];
  };
  const path = `/v1/threads/${thread.id}/messages`;
  const valid = { op: "operation-message-001", text: "hello" };
  for (const [status, body, mime] of [
    [400, "{", "application/json"],
    [400, JSON.stringify({ ...valid, options: { effort: "high" } }), "application/json"],
    [415, JSON.stringify(valid), "text/plain"],
  ] as const) {
    const result = await request(path, body, mime);
    expect(result.status).toBe(status);
    expect(result.headers.get("content-type")).toContain("application/json");
    expect(result.headers.get(protocolHeader)).toBe(protocolRange);
    expect(result.headers.get(sendRejectionHeader)).toBe(sendNotDispatched);
  }
  expect(send).not.toHaveBeenCalled();
  const blocked = await request(
    path,
    JSON.stringify({ ...valid, options: { permissionMode: "full-access" } }),
  );
  expect(blocked.status).toBe(403);
  expect(blocked.headers.get(sendRejectionHeader)).toBe(sendNotDispatched);
  expect(send).not.toHaveBeenCalled();

  const full = { status: "failed", reply: "", submissionRejected: true } as const;
  send.mockResolvedValueOnce(full);
  const emit = vi.fn();
  await chats.live(token, thread.id)!.run(valid.op, valid.text, new AbortController().signal, emit);
  expect(emit).toHaveBeenCalledExactlyOnceWith(full);
  expect(stream).not.toHaveBeenCalled();

  send.mockRejectedValueOnce(new Error("bridge response unavailable"));
  const unavailable = await request(path, JSON.stringify(valid));
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.has(sendRejectionHeader)).toBe(false);
  send.mockImplementationOnce(async () => {
    device = undefined;
    return { status: "pending", reply: "" };
  });
  const revoked = await request(path, JSON.stringify(valid));
  expect(revoked.status).toBe(403);
  expect(revoked.headers.has(sendRejectionHeader)).toBe(false);
  expect(send).toHaveBeenCalledTimes(3);
});

it("checks independent creation and execution grants for each request and live send", async () => {
  const device = digest("phone"),
    project = crypto.randomUUID();
  const policy = {
    readProjects: true,
    allowFull: false,
    otherModes: false,
    approveRequests: false,
    createProject: false,
    createThread: false,
  };
  const bridge = {
    createProject: vi.fn(async (name: string) => ({ id: project, name })),
    approvals: vi.fn(async (): Promise<MobileApproval[]> => []),
    decideApproval: vi.fn(async () => ({ answered: true as const })),
    createThread: vi.fn(async () => ({ id: "route", name: "thread" })),
    projects: vi.fn(),
    threads: async () => [{ id: "route", name: "thread" }],
    history: vi.fn(),
    stream: vi.fn(),
    send: vi.fn(),
    progress: vi.fn(),
  };
  const chats = sharedChats(
    () => (policy.readProjects ? device : undefined),
    bridge,
    () => policy.allowFull,
    () => policy,
  );
  const call = (path: string, body?: object) =>
    chats.http(
      new Request("https://example.test/v1/" + path, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      }),
      "phone",
    );
  const listing = "projects/" + project + "/threads";
  const { threads } = (await (await call(listing)).json()) as { threads: { id: string }[] };
  const live = chats.live("phone", threads[0].id)!;
  const op = "mobile-operation-123";
  const endpoint = "threads/" + threads[0].id + "/approvals";
  const answer = { id: crypto.randomUUID(), decision: "accept" };
  expect((await call(endpoint)).status).toBe(403);
  expect(bridge.approvals).not.toHaveBeenCalled();
  expect((await call(endpoint, answer)).status).toBe(403);
  policy.approveRequests = true;
  expect((await call(endpoint)).status).toBe(200);
  const command: MobileApproval = {
    id: answer.id,
    kind: "command",
    title: "执行命令",
    details: "synthetic legacy display",
    commandReview: { command: 'git status -- "fixture folder"', cwd: "fixture", reason: null },
  };
  bridge.approvals.mockResolvedValueOnce([command]);
  expect(await (await call(endpoint)).json()).toEqual([command]);
  const pending = Promise.withResolvers<MobileApproval[]>();
  bridge.approvals.mockReturnValueOnce(pending.promise);
  const authorizedRead = call(endpoint);
  policy.approveRequests = false;
  pending.resolve([command]);
  const deniedRead = await authorizedRead;
  expect(deniedRead.status).toBe(403);
  expect(await deniedRead.json()).toEqual({});
  policy.approveRequests = true;
  expect((await call(endpoint, { ...answer, decision: "always" })).status).toBe(400);
  expect((await call(endpoint, answer)).status).toBe(200);
  policy.approveRequests = false;
  expect((await call(endpoint, answer)).status).toBe(403);
  expect(bridge.decideApproval.mock.calls).toEqual([["route", answer.id, "accept", undefined]]);
  const send = () =>
    live.run(op, "hello", new AbortController().signal, () => {}, {
      permissionMode: "auto-review",
      followSessionPermission: true,
    });
  await expect(send()).rejects.toThrow();
  expect(
    (
      await call("threads/" + threads[0].id + "/messages", {
        op,
        text: "hello",
        options: { permissionMode: "request-approval", followSessionPermission: true },
      })
    ).status,
  ).toBe(403);
  expect((await call("projects", { name: "Project", op })).status).toBe(403);
  policy.createThread = true;
  const created = await call(listing, { name: "Thread", op });
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual({ thread: threads[0] });
  expect(await (await call(listing)).json()).toEqual({ threads });
  expect((await call("projects", { name: "Project", op })).status).toBe(403);
  policy.createProject = true;
  expect((await call("projects", { name: "Project", op })).status).toBe(201);
  policy.otherModes = true;
  await send();
  policy.otherModes = false;
  await expect(send()).rejects.toThrow();
  expect(bridge.send).toHaveBeenCalledTimes(1);
  policy.readProjects = false;
  expect((await call(listing, { name: "Hidden", op })).status).toBe(403);
  expect(live.authorized()).toBe(false);
});

it("serves the global catalog before any project read and discards discovery racing a revoked grant", async () => {
  const token = "a".repeat(43);
  const result = { references: [], partial: false };
  const resources = vi.fn(async () => result);
  const bridge = {
    resources,
    stream: vi.fn(),
    projects: vi.fn(),
    threads: vi.fn(),
    history: vi.fn(),
    send: vi.fn(),
    progress: vi.fn(),
  };
  const chats = sharedChats(() => digest(token), bridge);
  const session = pairing("PC", "https://example.test", {
    get: () => digest(token),
    set: vi.fn(),
    clear: vi.fn(),
  });
  const api = pairingApi(session, vi.fn(), Date.now, (req, bearer) => chats.http(req, bearer));
  const read = (bearer: string) =>
    api(
      new Request("https://example.test/v1/resources/skills", {
        headers: { Authorization: "Bearer " + bearer },
      }),
    );
  expect((await read("unknown")).status).toBe(403);
  expect(await (await read(token)).json()).toEqual(result);
  expect(resources).toHaveBeenCalledExactlyOnceWith(undefined, "skills");
  expect(bridge.projects).not.toHaveBeenCalled();
  let release!: () => void;
  resources.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(result);
      }),
  );
  const pending = read(token);
  chats.clear();
  release();
  expect((await pending).status).toBe(403);
});

it("browses an issued reference only from its authorized phone route and discards reads after revocation", async () => {
  const token = "browse-fixture-phone";
  const device = digest(token);
  const project = crypto.randomUUID();
  const handle = "a".repeat(48);
  const output = { kind: "skill" as const, name: "Sample", markdown: "# Sample" };
  const policy = {
    readProjects: true,
    allowFull: false,
    otherModes: false,
    approveRequests: false,
    createProject: false,
    createThread: false,
  };
  const resourceBrowse = vi.fn(async () => output);
  const chats = sharedChats(
    () => device,
    {
      stream: async () => {},
      projects: async () => [{ id: project, name: "Project" }],
      threads: async () => [
        { id: "fixture-a", name: "A" },
        { id: "fixture-b", name: "B" },
      ],
      history: async () => ({ lines: [] }),
      send: async () => ({ status: "pending", reply: "" }),
      progress: async () => ({ status: "completed", reply: "" }),
      resources: async () => ({
        references: [{ kind: "skills", handle, name: "Sample" }],
        partial: false,
      }),
      resourceBrowse,
    },
    undefined,
    () => policy,
  );
  const call = (path: string, body?: object, bearer = token) =>
    chats.http(
      new Request("https://example.test" + path, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body),
      }),
      bearer,
    );
  const {
    threads: [a, b],
  } = (await (await call("/v1/projects/" + project + "/threads")).json()) as {
    threads: [{ id: string }, { id: string }];
  };
  const base = "/v1/threads/" + a.id;
  const endpoint = base + "/resource-browse";
  expect((await call(endpoint, { handle })).status).toBe(404);
  expect((await call(base + "/resources/skills")).status).toBe(200);
  expect((await call(endpoint, { handle, path: "/private/SKILL.md" })).status).toBe(400);
  expect((await call(endpoint, { handle }, "stranger")).status).toBe(403);
  expect((await call("/v1/threads/" + b.id + "/resource-browse", { handle })).status).toBe(404);
  const authorized = await call(endpoint, { handle });
  expect(authorized.status).toBe(200);
  expect(authorized.headers.get("Cache-Control")).toBe("no-store");
  expect(await authorized.json()).toEqual(output);
  expect(resourceBrowse).toHaveBeenCalledExactlyOnceWith("fixture-a", { handle });

  let finish!: (value: typeof output) => void;
  resourceBrowse.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = call(endpoint, { handle });
  await vi.waitFor(() => expect(resourceBrowse).toHaveBeenCalledTimes(2));
  policy.readProjects = false;
  finish(output);
  expect((await pending).status).toBe(403);
  expect((await call(endpoint, { handle })).status).toBe(403);
  policy.readProjects = true;
  chats.clear();
  expect((await call(endpoint, { handle })).status).toBe(404);
});

it("negotiates structured computer approval separately from ordinary approval and thread access", async () => {
  const project = crypto.randomUUID();
  const id = crypto.randomUUID();
  const permissions = {
    readProjects: true,
    approveRequests: true,
    allowFull: false,
    otherModes: false,
    createProject: false,
    createThread: false,
  };
  const replies = vi.fn(async () => ({ answered: true as const }));
  const approval: MobileApproval = {
    id,
    kind: "command",
    title: "电脑操作",
    details: "查看窗口",
    computerApproval: {
      version: 1,
      target: "Window",
      capabilities: ["read"],
      scopes: ["once", "task", "session"],
    },
  };
  const reads = vi.fn(async () => [approval]);
  const timeline = vi.fn(async (): Promise<ThreadTimeline> => ({
    before: "older",
    lines: [
      {
        role: "activity",
        kind: "tool",
        status: "completed",
        text: "已批准（本会话）",
        computerApprovalReceipt: {
          version: 1,
          scope: "session",
          decision: "approved",
          target: "Window",
          capabilities: ["read"],
        },
      },
    ],
  }));
  const bridge = {
    projects: async () => [{ id: project, name: "Project" }],
    threads: async () => [{ id: "route", name: "Thread" }],
    approvals: reads,
    timeline,
    decideApproval: replies,
    history: vi.fn(),
    stream: vi.fn(),
    send: vi.fn(),
    progress: vi.fn(),
  };
  const chats = sharedChats(
    () => digest("phone"),
    bridge,
    undefined,
    () => permissions,
  );
  const get = async (path: string, version?: string, body?: object, session?: string) =>
    chats.http(
      new Request("https://example.test/v1/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          "content-type": "application/json",
          ...(version && { [computerApprovalVersionHeader]: version }),
          ...(session && { [computerApprovalSessionVersionHeader]: session }),
        },
        body: body && JSON.stringify(body),
      }),
      "phone",
    );
  const directory = (await (await get("projects/" + project + "/threads")).json()) as {
    threads: { id: string }[];
  };
  const endpoint = "threads/" + directory.threads[0].id + "/approvals";
  const answer = { version: 1, scope: "task" };
  const body = { id, decision: "computerApproval", computerApproval: answer };
  expect((await get(endpoint)).status).toBe(200);
  expect(reads).toHaveBeenLastCalledWith("route", undefined);
  expect((await get(endpoint, "1")).status).toBe(200);
  expect(reads).toHaveBeenLastCalledWith("route", undefined);
  const legacy = await get(endpoint, "2");
  expect(legacy.status).toBe(200);
  expect(await legacy.json()).toMatchObject([{ computerApproval: { scopes: ["once", "task"] } }]);
  expect(reads).toHaveBeenLastCalledWith("route", 2);
  const current = await get(endpoint, "2", undefined, String(computerApprovalWireVersion));
  expect(current.status).toBe(200);
  expect(await current.json()).toEqual([approval]);
  expect(reads).toHaveBeenLastCalledWith("route", computerApprovalWireVersion);
  const history = "threads/" + directory.threads[0].id + "/timeline";
  const legacyHistory = (await (await get(history, "2")).json()) as ThreadTimeline;
  expect(legacyHistory).toMatchObject({ before: "older", lines: [{ text: "已批准（本会话）" }] });
  expect(legacyHistory.lines[0]).not.toHaveProperty("computerApprovalReceipt");
  const currentHistory = await (
    await get(history, "2", undefined, String(computerApprovalWireVersion))
  ).json();
  expect(currentHistory).toMatchObject({
    lines: [{ computerApprovalReceipt: { scope: "session" } }],
  });
  expect((await get(endpoint, undefined, body)).status).toBe(400);
  expect((await get(endpoint, "1", body)).status).toBe(400);
  expect((await get(endpoint, "2", { ...body, decision: "accept" })).status).toBe(400);
  expect(
    (await get(endpoint, "2", { ...body, computerApproval: { ...answer, scope: "persistent" } }))
      .status,
  ).toBe(400);
  expect(
    (
      await get(endpoint, "2", {
        ...body,
        computerApproval: { ...answer, amounts: { screenshot: 1 } },
      })
    ).status,
  ).toBe(400);
  const session = { ...answer, scope: "session" };
  const sessionBody = { ...body, computerApproval: session };
  expect((await get(endpoint, "2", sessionBody)).status).toBe(400);
  expect(
    (await get(endpoint, undefined, sessionBody, String(computerApprovalWireVersion))).status,
  ).toBe(400);
  expect((await get(endpoint, "2", body)).status).toBe(200);
  expect(replies).toHaveBeenCalledExactlyOnceWith("route", id, answer, 2);
  expect((await get(endpoint, "2", sessionBody, String(computerApprovalWireVersion))).status).toBe(
    200,
  );
  expect(replies).toHaveBeenLastCalledWith("route", id, session, computerApprovalWireVersion);
  permissions.approveRequests = false;
  expect((await get(endpoint, "2", body)).status).toBe(403);
  expect(replies).toHaveBeenCalledTimes(2);
});
it("scopes activity previews to a device without granting a thread until directory lookup", async () => {
  const project = crypto.randomUUID();
  const raw = { id: "private-thread", name: "Review" };
  let allowed = true;
  const chats = sharedChats(
    () => digest("one"),
    {
      projects: async () => [
        { id: project, name: "P", activities: [{ ...raw, status: "running", at: 42 }] },
      ],
      threads: async () => [raw],
      history: async () => ({ lines: [] }),
      progress: vi.fn(),
      stream: vi.fn(),
      send: vi.fn(),
    },
    () => false,
    () => ({
      readProjects: allowed,
      allowFull: false,
      createThread: false,
      createProject: false,
      otherModes: false,
    }),
  );
  const call = (path: string) => chats.http(new Request("https://example.test/v1/" + path), "one");
  const index = (await (await call("projects")).json()) as {
    projects: import("@codexbun/mobile-protocol/chats").ChatProject[];
  };
  const id = index.projects[0].activities![0].id;
  expect(id).not.toBe(raw.id);
  expect((await call(`threads/${id}/history`)).ok).toBe(false);
  expect(await (await call(`projects/${project}/threads`)).json()).toMatchObject({
    threads: [{ id }],
  });
  expect((await call(`threads/${id}/history`)).ok).toBe(true);
  allowed = false;
  expect((await call("projects")).status).toBe(403);
});
