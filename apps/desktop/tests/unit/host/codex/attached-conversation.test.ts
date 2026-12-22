import { realpath } from "node:fs/promises";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { checkThreadWriter, trackThreadWriter } from "@host/codex/threads/threadWriter.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
vi.mock("@host/codex/threads/threadWriter.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/codex/threads/threadWriter.ts")>()),
  checkThreadWriter: vi.fn(),
  trackThreadWriter: vi.fn(),
}));

const parentId = "01900000-0000-7000-8000-000000000001";
const sideId = "01900000-0000-7000-8000-000000000002";

beforeEach(() => vi.resetAllMocks());

async function setup() {
  const workspace = await realpath(".");
  const base = readOnlyReceipt(sideId, workspace);
  const receipt = {
    ...base,
    thread: {
      ...base.thread,
      attachedToThreadId: parentId,
      parentThreadId: null,
      source: "appServer",
      turns: [],
      ephemeral: false,
    },
  };
  const onEvent = vi.fn();
  const request = vi.fn<Request>().mockResolvedValue(receipt);
  const close = vi.fn(async () => {});
  const release = vi.fn();
  vi.mocked(trackThreadWriter).mockReturnValue(release);
  const server = { request, close };
  vi.mocked(openAppServer).mockResolvedValue(server);
  return {
    options: { workspace, onEvent, attachedToThreadId: parentId },
    receipt,
    server,
    request,
    close,
    release,
  };
}

type Server = Awaited<ReturnType<typeof openAppServer>>;
type Request = Server["request"];

test("opens a new attached conversation with the fork schema and existing execution policy", async () => {
  const f = await setup();
  const { workspace, onEvent } = f.options;
  vi.mocked(openAppServer).mockResolvedValue({
    ...f.server,
    guiPlugins: ["excluded-plugin"],
    configuredDeveloperInstructions: "Existing user guidance.",
    defaultQuestionTool: true,
    privateProvider: {
      profileId: "profile",
      model: "selected-model",
      models: ["selected-model"],
      providerId: "selected-provider",
      computerRecipientBinding: "fixture",
      computerRecipientLabel: "fixture",
    },
  });
  f.request.mockResolvedValue({
    ...f.receipt,
    model: "selected-model",
    modelProvider: "selected-provider",
  });
  const session = await openConversation({
    ...f.options,
    projectId: "start-only-project",
    requireCanonicalWorkspace: true,
    onRecoveryPacket: vi.fn(),
    enableDefaultQuestions: () => true,
    instructions: {
      protectedWrites: "Use the host tool for protected writes.",
      selectedComputer: "Use verified, authorized targets.",
    },
  });
  expect(f.request.mock.calls).toEqual([
    [
      "thread/fork",
      {
        threadId: parentId,
        attachToSource: true,
        ephemeral: false,
        excludeTurns: true,
        cwd: workspace,
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        runtimeWorkspaceRoots: [workspace],
        model: "selected-model",
        modelProvider: "selected-provider",
        developerInstructions: "Existing user guidance.\n\nUse the host tool for protected writes.",
        config: {
          "plugins.excluded-plugin.enabled": false,
          "features.default_mode_request_user_input": true,
        },
      },
    ],
  ]);
  expect(onEvent.mock.calls).toEqual([[{ type: "thread", threadId: sideId }]]);
  expect(checkThreadWriter).not.toHaveBeenCalled();
  expect(trackThreadWriter).toHaveBeenCalledExactlyOnceWith(sideId);
  await session.close();
  expect(f.release).toHaveBeenCalledOnce();
});

test("does not fall back when the engine rejects an attached fork", async () => {
  const f = await setup();
  f.request.mockRejectedValue(new Error("source requires paginated history"));
  await expect(openConversation(f.options)).rejects.toThrow("source requires paginated history");
  expect(f.request.mock.calls.map(([method]) => method)).toEqual(["thread/fork"]);
  expect(f.options.onEvent).not.toHaveBeenCalled();
  expect(trackThreadWriter).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
});

test.each([
  ["absent attachment", { attachedToThreadId: undefined }],
  ["wrong attachment", { attachedToThreadId: sideId }],
  ["missing persistence", { ephemeral: undefined }],
  ["ephemeral", { ephemeral: true }],
  ["subagent ancestry", { parentThreadId: parentId }],
  ["subagent source", { source: { subAgent: "review" } }],
])("rejects an attached fork receipt with %s", async (_label, thread) => {
  const f = await setup();
  f.request.mockResolvedValue({ ...f.receipt, thread: { ...f.receipt.thread, ...thread } });
  await expect(openConversation(f.options)).rejects.toThrow();
  expect(f.request.mock.calls.map(([method]) => method)).toEqual(["thread/fork"]);
  expect(f.options.onEvent).not.toHaveBeenCalled();
  expect(trackThreadWriter).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
});

test("does not open the parent itself or accept an invalid attachment option", async () => {
  const f = await setup();
  for (const options of [
    { ...f.options, resumeThreadId: parentId },
    { ...f.options, attachedToThreadId: " " },
    { ...f.options, ephemeral: true },
  ]) {
    await expect(openConversation(options)).rejects.toThrow();
  }
  expect(openAppServer).not.toHaveBeenCalled();
  f.request.mockResolvedValue({ ...f.receipt, thread: { ...f.receipt.thread, id: parentId } });
  await expect(openConversation(f.options)).rejects.toThrow();
  expect(f.options.onEvent).not.toHaveBeenCalled();
  expect(trackThreadWriter).not.toHaveBeenCalled();
});

test("resumes the exact side ID with the normal policy and writer checks", async () => {
  const f = await setup();
  f.request.mockImplementation(async () => {
    expect(checkThreadWriter).toHaveBeenCalledTimes(2);
    expect(checkThreadWriter).toHaveBeenNthCalledWith(1, sideId);
    expect(checkThreadWriter).toHaveBeenNthCalledWith(2, sideId);
    expect(trackThreadWriter).toHaveBeenCalledExactlyOnceWith(sideId);
    return f.receipt;
  });
  const session = await openConversation({ ...f.options, resumeThreadId: sideId });
  expect(f.request.mock.calls).toEqual([
    [
      "thread/resume",
      {
        threadId: sideId,
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        runtimeWorkspaceRoots: [f.options.workspace],
        excludeTurns: false,
      },
    ],
  ]);
  expect(f.options.onEvent.mock.calls).toEqual([[{ type: "thread", threadId: sideId }]]);
  await session.close();
  expect(f.release).toHaveBeenCalledOnce();
});

test.each(["owner", "persistence", "subagent", "thread ID", "policy"])(
  "rejects an attached resume with the wrong %s and releases the writer",
  async (field) => {
    const f = await setup();
    const thread = { ...f.receipt.thread };
    if (field === "owner") thread.attachedToThreadId = sideId;
    if (field === "persistence") thread.ephemeral = true;
    if (field === "subagent") thread.source = "subAgent";
    if (field === "thread ID") thread.id = parentId;
    f.request.mockResolvedValue({
      ...f.receipt,
      thread,
      ...(field === "policy" && { approvalPolicy: "on-request" }),
    });
    await expect(openConversation({ ...f.options, resumeThreadId: sideId })).rejects.toThrow();
    expect(f.options.onEvent).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledOnce();
  },
);

test("does not resume an attached thread when an external writer owns it", async () => {
  const f = await setup();
  vi.mocked(checkThreadWriter)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("busy"));
  await expect(openConversation({ ...f.options, resumeThreadId: sideId })).rejects.toThrow("busy");
  expect(f.request).not.toHaveBeenCalled();
  expect(trackThreadWriter).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
});

test("keeps ordinary resume compatible but never opens an attached receipt as a root writer", async () => {
  const f = await setup();
  const options = { ...f.options, attachedToThreadId: undefined, resumeThreadId: sideId };
  await expect(openConversation(options)).rejects.toThrow();
  expect(f.options.onEvent).not.toHaveBeenCalled();
  f.request.mockResolvedValue({
    ...f.receipt,
    thread: { id: sideId, cwd: f.options.workspace, turns: [] },
  });
  const session = await openConversation(options);
  expect(f.options.onEvent).toHaveBeenCalledExactlyOnceWith({ type: "thread", threadId: sideId });
  await session.close();
});
