import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { openConversation } from "@host/codex/client/conversation.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import type { ConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";
import type { DesktopRPC } from "@shared/desktopRpc.ts";
import { createQueueJournal } from "@host/workspace/turns/queueJournal.ts";
import * as projectThreads from "@host/codex/threads/projectThreads.ts";

vi.mock("@host/codex/client/conversation.ts", () => ({ openConversation: vi.fn() }));

const open = vi.mocked(openConversation);
const firstPath = resolve("first-project");
const secondPath = resolve("second-project");
const threadId = "thread-1";
const turnId = "turn-1";
type Conversation = Awaited<ReturnType<typeof openConversation>>;
type DesktopEvent = DesktopRPC["webview"]["messages"]["conversationEvent"];

beforeEach(() => {
  open.mockReset();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeSession() {
  return {
    threadId,
    history: [] as RestoredTurn[],
    steerTurn: vi.fn<Conversation["steerTurn"]>(),
    interruptTurn: vi.fn<Conversation["interruptTurn"]>(),
    decideCommandApproval: vi.fn(),
    decideFileApproval: vi.fn<Conversation["decideFileApproval"]>(),
    answerPlanQuestion: vi.fn(),
    listMcpDirectory: vi.fn(async () => []),
    verifyComposerResources: vi.fn(),
    sendMessage: vi.fn<Conversation["sendMessage"]>(),
    revertForEdit: vi.fn<Conversation["revertForEdit"]>(),
    close: vi.fn(async () => {}),
  };
}

function setup() {
  const pick = vi
    .fn<() => Promise<string[]>>()
    .mockResolvedValueOnce([firstPath])
    .mockResolvedValueOnce([secondPath]);
  const publish = vi.fn<(event: DesktopEvent) => void>();
  const workspace = createWindowWorkspace(
    pick,
    { binary: resolve("codex.exe"), onEvent: vi.fn() },
    publish,
  );
  return { workspace, publish };
}

const firstRequest = { requestId: "request-1", workspacePath: firstPath, text: "hello" };

test("rejects an unselected or mismatched workspace and blank text before starting a conversation", async () => {
  const { workspace, publish } = setup();
  expect(() => workspace.submitMessage(firstRequest)).toThrow();
  await workspace.selectWorkspace();
  expect(() => workspace.submitMessage({ ...firstRequest, workspacePath: secondPath })).toThrow();
  expect(() => workspace.submitMessage({ ...firstRequest, text: " \t\n " })).toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

test("acknowledges before the handshake, stays busy through the turn, and publishes every event in order", async () => {
  const { workspace, publish } = setup();
  const handshake = deferred<Conversation>();
  const turn = deferred<void>();
  const session = makeSession();
  session.sendMessage.mockReturnValue(turn.promise);
  open.mockReturnValue(handshake.promise);
  await workspace.selectWorkspace();

  expect(workspace.submitMessage(firstRequest)).toStrictEqual({
    requestId: firstRequest.requestId,
  });
  const competing = { ...firstRequest, requestId: "competing" };
  expect(() => workspace.submitMessage(competing)).toThrow();
  expect(session.sendMessage).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const emit = open.mock.calls[0]![0].onEvent;
  const thread = { type: "thread", threadId } as const;
  emit(thread);
  handshake.resolve(session);
  await vi.waitFor(() => expect(session.sendMessage).toHaveBeenCalledWith(firstRequest.text));
  expect(() => workspace.submitMessage(competing)).toThrow();
  const delta = { type: "delta", threadId, turnId, itemId: "item-1", text: "ha" } as const;
  const command = { threadId, turnId, itemId: "cmd-1", cwd: firstPath, command: "read-file" };
  const chunk = {
    type: "commandOutputDelta",
    threadId,
    turnId,
    itemId: command.itemId,
    delta: "x",
  } as const;
  const turned: ConversationEvent[] = [
    { type: "turn", threadId, turnId },
    delta,
    { ...delta },
    {
      type: "commandStarted",
      ...command,
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    },
    chunk,
    { ...chunk },
    { type: "commandCompleted", ...command, status: "failed", aggregatedOutput: "xx", exitCode: 1 },
    { ...delta, type: "message", text: "haha" },
    { type: "completed", threadId, turnId },
  ];
  for (const event of turned) emit(event);
  turn.resolve();
  await setImmediate();
  const expected = [thread, ...turned].map((event) => ({
    requestId: firstRequest.requestId,
    workspacePath: firstPath,
    event,
  }));
  expect(publish.mock.calls.map(([entry]) => entry)).toStrictEqual(expected);
  expect(session.sendMessage).toHaveBeenCalledTimes(1);
});

test("forwards prepared main and steer attachment receipts through the owned workspace", async () => {
  const { workspace, publish } = setup();
  const turn = deferred<void>();
  const session = makeSession();
  session.sendMessage.mockReturnValue(turn.promise);
  open.mockResolvedValueOnce(session);
  const first = { name: "main.txt", mimeType: "text/plain", base64: "bWFpbg==" };
  const second = { name: "follow-up.txt", mimeType: "text/plain", base64: "c3RlZXI=" };
  const mainLabels = [{ name: first.name, index: 0, preparation: { kind: "body" } }] as const;
  const steerLabels = [{ name: second.name, index: 1, preparation: { kind: "body" } }] as const;
  const receipt = { turnId, fileAttachments: [...steerLabels] };
  const mobileReceipt = {
    turnId,
    fileAttachments: steerLabels.map((file) => ({ ...file, index: 2 })),
  };
  session.steerTurn.mockResolvedValueOnce(receipt).mockResolvedValueOnce(mobileReceipt);
  try {
    await workspace.selectWorkspace();
    workspace.submitMessage({ ...firstRequest, attachments: [first] });
    await vi.waitFor(() => expect(session.sendMessage).toHaveBeenCalledOnce());
    const emit = open.mock.lastCall![0].onEvent;
    const route = { workspacePath: firstPath, requestId: firstRequest.requestId };
    const event: ConversationEvent = {
      type: "turn",
      threadId,
      turnId,
      fileAttachments: [...mainLabels],
    };
    emit(event);
    expect(publish).toHaveBeenLastCalledWith({ ...route, event });

    const target = { ...route, threadId, turnId, text: "follow-up", attachments: [second] };
    await expect(workspace.steerTurn(target)).resolves.toEqual(receipt);
    expect(publish).toHaveBeenLastCalledWith({ ...route, event });
    await expect(workspace.steerTurn(target, "control-1")).resolves.toEqual(mobileReceipt);
    expect(publish).toHaveBeenLastCalledWith({
      ...route,
      event: {
        type: "mobileSteer",
        threadId,
        turnId,
        id: "control-1",
        text: target.text,
        fileAttachments: mobileReceipt.fileAttachments,
      },
    });
  } finally {
    turn.resolve();
    await workspace.close();
  }
});

test("reports startup and turn failures on their own requests and accepts a successful retry", async () => {
  const { workspace, publish } = setup();
  const session = makeSession();
  session.sendMessage
    .mockRejectedValueOnce(new Error("turn failed"))
    .mockImplementationOnce(async () => {
      open.mock.lastCall![0].onEvent({ type: "completed", threadId, turnId });
    });
  open.mockRejectedValueOnce(new Error("handshake failed")).mockResolvedValue(session);
  await workspace.selectWorkspace();
  for (const [requestId, message] of [
    ["startup", "handshake failed"],
    ["turn", "turn failed"],
  ] as const) {
    expect(workspace.submitMessage({ ...firstRequest, requestId })).toStrictEqual({ requestId });
    await vi.waitFor(() =>
      expect(publish).toHaveBeenLastCalledWith({
        requestId,
        workspacePath: firstPath,
        event: { type: "error", message },
      }),
    );
  }
  expect(workspace.submitMessage({ ...firstRequest, requestId: "retry" })).toStrictEqual({
    requestId: "retry",
  });
  await vi.waitFor(() =>
    expect(publish).toHaveBeenLastCalledWith({
      requestId: "retry",
      workspacePath: firstPath,
      event: { type: "completed", threadId, turnId },
    }),
  );
  expect(publish).toHaveBeenCalledTimes(4);
  expect(publish).toHaveBeenNthCalledWith(2, {
    requestId: "turn",
    workspacePath: firstPath,
    event: { type: "thread", threadId },
  });
});

test("ignores a released session's callbacks during the next request and after window close", async () => {
  const { workspace, publish } = setup();
  const old = makeSession();
  const current = makeSession();
  const firstTurn = deferred<void>();
  for (const session of [old, current]) {
    const turn = session === old ? firstTurn : deferred<void>();
    session.sendMessage.mockReturnValue(turn.promise);
    session.close.mockImplementation(async () => {
      turn.reject(new Error("session closed"));
    });
    open.mockResolvedValueOnce(session);
  }
  await workspace.selectWorkspace();
  workspace.submitMessage(firstRequest);
  await vi.waitFor(() => expect(old.sendMessage).toHaveBeenCalledTimes(1));
  await expect(workspace.selectWorkspace()).rejects.toThrow(/busy/i);
  firstTurn.resolve();
  await setImmediate();
  await workspace.selectWorkspace();
  await setImmediate();
  expect(old.close).toHaveBeenCalledTimes(1);
  const second = { ...firstRequest, workspacePath: secondPath, requestId: "request-2" };
  workspace.submitMessage(second);
  await vi.waitFor(() => expect(current.sendMessage).toHaveBeenCalledTimes(1));
  const oldEvent = open.mock.calls[0]![0].onEvent;
  const currentEvent = open.mock.calls[1]![0].onEvent;
  const delta = { type: "delta", text: "hi", threadId, turnId } as const;
  oldEvent(delta);
  currentEvent(delta);
  await workspace.close();
  currentEvent(delta);
  oldEvent(delta);
  await setImmediate();
  expect(current.close).toHaveBeenCalledTimes(1);
  const thread = { type: "thread", threadId };
  expect(publish.mock.calls).toStrictEqual([
    [{ requestId: firstRequest.requestId, workspacePath: firstPath, event: thread }],
    [{ requestId: second.requestId, workspacePath: secondPath, event: thread }],
    [{ requestId: second.requestId, workspacePath: secondPath, event: delta }],
  ]);
});

test("sendMessage still waits for the active turn to settle", async () => {
  const { workspace } = setup();
  const turn = deferred<void>();
  const session = makeSession();
  session.sendMessage.mockReturnValue(turn.promise);
  open.mockResolvedValue(session);
  await workspace.selectWorkspace();
  const settled = vi.fn();
  const sending = workspace.sendMessage("wait for completion").then(settled);
  await vi.waitFor(() => expect(session.sendMessage).toHaveBeenCalledWith("wait for completion"));
  await setImmediate();
  expect(settled).not.toHaveBeenCalled();
  turn.resolve();
  await sending;
  expect(settled).toHaveBeenCalledTimes(1);
});

test("only forwards file decisions from the active renderer submission", async () => {
  const { workspace } = setup();
  const conversation = makeSession();
  const turn = deferred<void>();
  conversation.sendMessage.mockReturnValue(turn.promise);
  conversation.close.mockImplementation(async () => turn.resolve());
  open.mockResolvedValue(conversation);
  try {
    await workspace.selectWorkspace();
    workspace.submitMessage(firstRequest);
    await vi.waitFor(() => expect(conversation.sendMessage).toHaveBeenCalled());
    const enabled = open.mock.calls[0]![0].enableFileApprovals;
    expect(typeof enabled === "function" && enabled()).toBe(true);
    const answer = {
      threadId,
      turnId,
      itemId: "patch",
      approvalKey: "offer",
      workspacePath: firstPath,
      requestId: firstRequest.requestId,
      decision: "accept",
    } as const;
    expect(() => workspace.decideFileApproval({ ...answer, requestId: "stale" })).toThrow();
    expect(conversation.decideFileApproval).not.toHaveBeenCalled();
    expect(workspace.decideFileApproval(answer)).toEqual({ answered: true });
    expect(conversation.decideFileApproval).toHaveBeenCalledExactlyOnceWith(answer);
    await expect(workspace.selectWorkspace()).rejects.toThrow(/busy/i);
  } finally {
    await workspace.close();
  }
});

test("routes stop only to the current submission and keeps it busy after the receipt", async () => {
  const { workspace, publish } = setup();
  const session = makeSession();
  const turn = deferred<void>();
  session.sendMessage.mockReturnValueOnce(turn.promise);
  open.mockResolvedValue(session);
  const target = { workspacePath: firstPath, requestId: firstRequest.requestId, threadId, turnId };
  await workspace.selectWorkspace();
  workspace.submitMessage(firstRequest);
  await vi.waitFor(() => expect(session.sendMessage).toHaveBeenCalled());
  for (const stale of [
    { ...target, workspacePath: secondPath },
    { ...target, requestId: "old" },
  ]) {
    await expect(workspace.interruptTurn(stale)).rejects.toThrow("no longer active");
  }
  expect(session.interruptTurn).not.toHaveBeenCalled();
  await expect(workspace.interruptTurn(target)).resolves.toEqual({ requested: true });
  expect(session.interruptTurn.mock.calls).toEqual([[{ threadId, turnId }]]);
  expect(() => workspace.submitMessage({ ...firstRequest, requestId: "next" })).toThrow(
    /in progress/,
  );
  const event = { type: "interrupted", threadId, turnId } as const;
  open.mock.calls[0]![0].onEvent(event);
  turn.resolve();
  await setImmediate();
  expect(publish).toHaveBeenCalledWith({
    workspacePath: firstPath,
    requestId: firstRequest.requestId,
    event,
  });
  await expect(workspace.interruptTurn(target)).rejects.toThrow("no longer active");
  workspace.submitMessage({ ...firstRequest, requestId: "next" });
  await vi.waitFor(() => expect(session.sendMessage).toHaveBeenCalledTimes(2));
  expect(open).toHaveBeenCalledTimes(1);
  await workspace.close();
});

test("a restarted workspace restores only its bound thread before accepting new input", async () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-restart-"));
  try {
    const a = join(root, "小忧 甲"),
      b = join(root, "小忧 乙"),
      index = join(root, "bindings");
    mkdirSync(a);
    mkdirSync(b);
    const first = makeSession(),
      resumed = makeSession();
    resumed.history = [{ threadId, turnId, prompt: "previous", status: "interrupted", events: [] }];
    open.mockResolvedValueOnce(first).mockResolvedValueOnce(resumed);
    const native = (pick: string[]) =>
      createWindowWorkspace(async () => pick, undefined, vi.fn(), createThreadStore(index));
    const one = native([a]);
    await one.selectWorkspace();
    expect(await one.getConversationHistory({ workspacePath: a })).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    const image = "data:image/png;base64,iVBORw0KGgo=";
    const prompt = "previous\nprivate second line";
    one.submitMessage({ requestId: "first", workspacePath: a, text: prompt, images: [image] });
    await vi.waitFor(() => expect(first.sendMessage).toHaveBeenCalledWith(prompt, [image]));
    await one.close();
    const two = native([b]);
    expect(two.getWorkspace()?.path).toBe(a);
    expect(() =>
      two.submitMessage({ workspacePath: a, requestId: "stale", text: "hello" }),
    ).toThrow(/history/);
    const get = () => two.getConversationHistory({ workspacePath: a });
    expect(await Promise.all([get(), get()])).toEqual([resumed.history, resumed.history]);
    expect(open.mock.calls.at(-1)?.[0]).toMatchObject({ workspace: a, resumeThreadId: threadId });
    expect(resumed.sendMessage).not.toHaveBeenCalled();
    expect(resumed.decideFileApproval).not.toHaveBeenCalled();
    await two.sendMessage("continue");
    expect(open).toHaveBeenCalledTimes(2);
    await two.selectWorkspace();
    expect(await two.getConversationHistory({ workspacePath: b })).toEqual([]);
    expect(open).toHaveBeenCalledTimes(2);
    expect(() => get()).toThrow(/selected/);
    const contents = readdirSync(index).map((file) => readFileSync(join(index, file), "utf8"));
    expect(createThreadStore(index).projectThreads(a).threads).toEqual([
      { id: threadId, title: "previous" },
    ]);
    expect(contents.join("")).not.toMatch(/private second line|continue|data:image|iVBORw0KGgo/);
    await two.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a corrupt binding cannot be silently replaced with a new thread", async () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-bind-"));
  try {
    const index = join(root, "bindings"),
      store = createThreadStore(index);
    store.select(root);
    store.bind(root, "existing");
    expect(() => store.bind(root, "replacement")).toThrow();
    expect(store.thread(root)).toBe("existing");
    const file = readdirSync(index).find((name) => name !== "last-workspace.json")!;
    writeFileSync(join(index, file), "{");
    const workspace = createWindowWorkspace(async () => [], undefined, vi.fn(), store);
    await expect(workspace.getConversationHistory({ workspacePath: root })).rejects.toThrow();
    expect(() =>
      workspace.submitMessage({ workspacePath: root, requestId: "stale", text: "new" }),
    ).toThrow(/history/);
    expect(open).not.toHaveBeenCalled();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("restored file-only messages retain the journal until the engine dispatch callback", async () => {
  const root = mkdtempSync(join(tmpdir(), "codexbun-recover-file-"));
  const project = join(root, "project");
  const store = createThreadStore(join(root, "bindings"));
  const savedThread = "12345678-1234-7123-8123-123456789abc";
  const journal = createQueueJournal(join(root, "queue-journal"));
  const attachments = [{ name: "note.txt", mimeType: "text/plain", base64: "bm90ZQ==" }];
  const resumed = { ...makeSession(), threadId: savedThread };
  mkdirSync(project);
  store.select(project);
  store.bind(project, savedThread);
  journal.put({
    id: "paused",
    origin: { workspacePath: project, threadId: savedThread, turnId, requestId: "earlier" },
    text: "",
    images: [],
    attachments,
  });
  open.mockResolvedValue(resumed);
  const history = vi.spyOn(projectThreads, "readProjectThreadHistory").mockResolvedValue([]);
  const desktop = createWindowWorkspace(
    async () => [],
    undefined,
    vi.fn(),
    store,
    join(root, "local-chats"),
  );
  try {
    await desktop.getConversationHistory({ workspacePath: project });
    expect(() =>
      desktop.submitMessage({
        workspacePath: project,
        expectedThreadId: savedThread,
        requestId: "unsafe-edit",
        text: "edited with attachment",
        attachments,
        editFrom: { turnId, expectedLastTurnId: turnId, originalText: "earlier" },
      }),
    ).toThrow("编辑重发不支持附件或计划模式");
    expect(resumed.revertForEdit).not.toHaveBeenCalled();
    const dispatch = Promise.withResolvers<void>();
    const readCatalog = vi.spyOn(store, "projectThreads");
    resumed.sendMessage.mockImplementation(
      async (text, images, _options, _resources, commit, files) => {
        expect({ text, images, files }).toEqual({ text: "", images: [], files: attachments });
        expect(journal.list(project, savedThread)).toHaveLength(1);
        readCatalog.mockClear();
        await commit!();
        expect(readCatalog).toHaveBeenCalledExactlyOnceWith(project);
        expect(journal.list(project, savedThread)).toHaveLength(0);
        dispatch.resolve();
      },
    );
    desktop.submitMessage({
      workspacePath: project,
      expectedThreadId: savedThread,
      requestId: "send-file",
      text: "",
      attachments,
      recoveredQueueId: "paused",
    });
    await dispatch.promise;
    await setImmediate();
    expect(resumed.sendMessage).toHaveBeenCalledTimes(1);
  } finally {
    await desktop.close();
    history.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["switch", "archive", "permission"] as const)(
  "a saved attachment request cannot dispatch after a %s change during preparation",
  async (change) => {
    const root = mkdtempSync(join(tmpdir(), "codexbun-attachment-guard-"));
    const project = join(root, "project");
    const store = createThreadStore(join(root, "bindings"));
    const journal = createQueueJournal(join(root, "queue-journal"));
    const savedThread = "12345678-1234-7123-8123-123456789abc";
    const alternate = "12345678-1234-7123-8123-123456789abd";
    const attachments = [{ name: "note.txt", mimeType: "text/plain", base64: "bm90ZQ==" }];
    const parked = {
      id: "paused",
      origin: { workspacePath: project, threadId: savedThread, turnId, requestId: "earlier" },
      images: [],
      attachments,
      text: "",
    };
    mkdirSync(project);
    store.select(project);
    store.bind(project, alternate);
    store.activate(project, null);
    store.bind(project, savedThread);
    journal.put(parked);
    const history = vi.spyOn(projectThreads, "readProjectThreadHistory").mockResolvedValue([]);
    const publish = vi.fn<(event: DesktopEvent) => void>();
    const resumed = { ...makeSession(), threadId: savedThread };
    const preparing = deferred<void>();
    const prepared = deferred<void>();
    const startTurn = vi.fn();
    let fullAccess = true;
    open.mockResolvedValue(resumed);
    resumed.sendMessage.mockImplementation(async (_text, _images, _options, _resources, commit) => {
      preparing.resolve();
      await prepared.promise;
      await commit!();
      startTurn();
    });
    const desktop = createWindowWorkspace(
      async () => [],
      { onEvent: vi.fn(), fullAccessAvailable: () => fullAccess },
      publish,
      store,
      join(root, "local-chats"),
    );
    try {
      await desktop.getConversationHistory({ workspacePath: project });
      desktop.submitMessage({
        workspacePath: project,
        expectedThreadId: savedThread,
        requestId: "stale-attachment",
        text: "",
        attachments,
        recoveredQueueId: parked.id,
        ...(change === "permission" && { permissionMode: "full-access" as const }),
      });
      await vi.waitFor(() => expect(resumed.sendMessage).toHaveBeenCalledOnce());
      await preparing.promise;
      if (change === "archive")
        store.editProjectThread(project, savedThread, { kind: "archive" }, undefined, true);
      else if (change === "switch") store.activate(project, alternate);
      const projectCatalog = store.projectThreads.bind(store);
      const readCatalog = vi.spyOn(store, "projectThreads");
      if (change === "permission") {
        readCatalog.mockImplementationOnce((path) => {
          const catalog = projectCatalog(path);
          fullAccess = false;
          return catalog;
        });
      }
      prepared.resolve();
      await vi.waitFor(() =>
        expect(publish).toHaveBeenCalledWith(
          expect.objectContaining({
            requestId: "stale-attachment",
            event: expect.objectContaining({
              type: "error",
              submissionRejected: true,
              ...(change === "permission" && {
                message: "CodexBun 已关闭完全访问，请选择其他权限模式。",
              }),
            }),
          }),
        ),
      );
      expect(readCatalog).toHaveBeenCalledExactlyOnceWith(project);
      expect(startTurn).not.toHaveBeenCalled();
      expect(journal.list(project, savedThread)).toEqual([parked]);
    } finally {
      prepared.resolve();
      await desktop.close();
      history.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("invalid attachments are rejected before opening or reserving; image-only RPC sends a validated snapshot", async () => {
  const { workspace, publish } = setup();
  await workspace.selectWorkspace();
  const image = "data:image/png;base64,iVBORw0KGgo=";
  const invalid = `${image}private`;
  expect(() => workspace.submitMessage({ ...firstRequest, images: [invalid] })).toThrow(
    /^Expected an inline PNG or JPEG image of at most 512 KiB$/,
  );
  expect(open).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  const session = makeSession();
  open.mockResolvedValue(session);
  const images = [image];
  expect(workspace.submitMessage({ ...firstRequest, text: "", images })).toEqual({
    requestId: firstRequest.requestId,
  });
  images[0] = invalid;
  await vi.waitFor(() => expect(session.sendMessage).toHaveBeenCalledWith("", [image]));
  await workspace.close();
});
