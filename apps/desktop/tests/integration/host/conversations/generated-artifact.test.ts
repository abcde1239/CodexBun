import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { createArtifactReceipts } from "@host/codex/turns/artifactReceipts.ts";
import { artifactBudget, readGeneratedArtifact } from "@host/codex/turns/generatedArtifact.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { readProjectThreadHistory } from "@host/codex/threads/projectThreads.ts";
import { readHistoricalUserImage } from "@host/codex/turns/userImages.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
import { fixturePng, pngChunk } from "../../../fixtures/generatedArtifact.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "12345678-1234-7123-8123-123456789abc";
const turnId = "turn-1";
const result = fixturePng();
const runDir = process.env.CODEXBUN_ARTIFACT_FIXTURE_ROOT ?? tmpdir();

function image(id = "call_1", pathThread = threadId) {
  return {
    type: "imageGeneration",
    id,
    status: "completed",
    // This file intentionally does not exist. The implementation must not try to read it.
    savedPath: join(runDir, "unavailable-profile", "generated_images", pathThread, `${id}.png`),
    result,
    failure: null,
    revisedPrompt: "not passed to renderer",
  };
}

function history(items: unknown[], id = turnId) {
  return [{ id, status: "completed", items }];
}

function preview(raw: unknown, budget = artifactBudget()) {
  return readGeneratedArtifact(raw, threadId, turnId, budget);
}

const fixtures: string[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await rm(fixture, { recursive: true, force: true });
});

async function workspaceFixture() {
  await mkdir(runDir, { recursive: true });
  const created = await mkdtemp(join(runDir, "image-fixture-"));
  fixtures.push(created);
  return realpath(created);
}

test("historical user images stay bound to the verified project and thread media scope", async () => {
  const workspace = await workspaceFixture();
  const codexHome = await workspaceFixture();
  const media = join(codexHome, "sessions", threadId);
  const otherMedia = join(codexHome, "sessions", "other-thread");
  await mkdir(media, { recursive: true });
  await mkdir(otherMedia, { recursive: true });
  const local = join(workspace, "local.png");
  const ownMedia = join(media, "attachment.png");
  const foreignMedia = join(otherMedia, "attachment.png");
  for (const path of [local, ownMedia, foreignMedia])
    await writeFile(path, Buffer.from(result, "base64"));
  const alias = join(workspace, "linked");
  await symlink(otherMedia, alias, process.platform === "win32" ? "junction" : "dir");
  const request = vi.fn(async () => ({
    thread: {
      id: threadId,
      cwd: workspace,
      archived: false,
      ephemeral: false,
      turns: history([
        {
          id: "user",
          type: "userMessage",
          content: [local, ownMedia, foreignMedia, join(alias, "attachment.png")].map((path) => ({
            type: "localImage",
            path,
          })),
        },
      ]),
    },
  }));
  vi.stubEnv("CODEX_HOME", codexHome);
  vi.mocked(openAppServer).mockResolvedValue({ request, close: vi.fn(async () => {}) });
  try {
    const read = (index: number) =>
      readHistoricalUserImage(
        workspace,
        undefined,
        new AbortController().signal,
        threadId,
        turnId,
        index,
      );
    const image = { url: `data:image/png;base64,${result}` };
    await expect(read(0)).resolves.toEqual(image);
    await expect(read(1)).resolves.toEqual(image);
    await expect(read(2)).rejects.toThrow("不在当前项目");
    await expect(read(3)).rejects.toThrow("路径已变化");
    await expect(read(4)).rejects.toThrow("找不到此历史附件");
  } finally {
    vi.unstubAllEnvs();
    vi.mocked(openAppServer).mockReset();
  }
});

test("only accepts bounded static PNG bytes on the producer's completed inline item", () => {
  expect(preview(image())?.event).toEqual({
    type: "generatedArtifact",
    threadId,
    turnId,
    itemId: "call_1",
    filename: "call_1.png",
    base64: result,
    width: 1,
    height: 1,
  });
  const bytes = Buffer.from(result, "base64");
  bytes[40] ^= 1;
  for (const bad of [
    { type: "imageView" },
    { type: "commandExecution" },
    { type: "agentMessage" },
    { status: "inProgress" },
    { status: "failed" },
    { failure: { code: "failed" } },
    { savedPath: undefined },
    { savedPath: "file:///generated_images/call_1.png" },
    { savedPath: join(runDir, "unrelated.png") },
    { savedPath: image("call_2").savedPath },
    { savedPath: image("call_1", "other-thread").savedPath },
    { fileId: "opaque" },
    { result: "" },
    { result: `data:image/png;base64,${result}` },
    { result: `${result}\n` },
    { result: "A".repeat(6 * 1024 * 1024) },
    { result: fixturePng({ width: 4097 }) },
    { result: bytes.toString("base64") },
    { result: fixturePng({ raster: Buffer.alloc(20) }) },
    { result: fixturePng({ raster: Buffer.from([6, 0, 0, 0]) }) },
    { result: fixturePng({ extra: [pngChunk("acTL", Buffer.alloc(8))] }) },
    { result: fixturePng({ extra: [pngChunk("iCCP", Buffer.alloc(8))] }) },
    {
      result: Buffer.concat([Buffer.from(result, "base64"), Buffer.from("trailer")]).toString(
        "base64",
      ),
    },
  ])
    expect(preview({ ...image(), ...bad })).toBeUndefined();
  const budget = artifactBudget();
  for (let index = 0; index < 8; index++)
    expect(preview(image(`call_${index}`), budget)).toBeDefined();
  expect(preview(image("call_9"), budget)).toBeUndefined();
});

test("publishes a completion only for the confirmed active turn and restores matching bytes after restart", async () => {
  const workspace = await workspaceFixture();
  const path = join(workspace, "host-receipts.sqlite");
  const artifactReceipts = createArtifactReceipts(path);
  const onEvent = vi.fn();
  const wireHistory = history([
    image(),
    image("too_late"),
    {
      type: "agentMessage",
      id: "note",
      text: "![not an artifact](file:///outside.png)",
    },
  ]);
  let receive!: Parameters<typeof openAppServer>[0]["onNotification"];
  let finish!: (id: string) => void;
  vi.mocked(openAppServer).mockImplementation(async ({ onNotification }) => {
    receive = onNotification;
    return {
      async request(method) {
        const receipt = readOnlyReceipt(threadId, workspace);
        const thread = {
          ...receipt.thread,
          model: "history-model",
          reasoningEffort: "medium",
          turns: wireHistory,
          ephemeral: false,
          archived: false,
        };
        if (method === "thread/start") return receipt;
        if (method === "thread/resume") return { ...receipt, thread };
        if (method === "thread/read") return { thread };
        if (method === "turn/start")
          return new Promise((resolve) => {
            finish = (id) => resolve({ turn: { id } });
            receive({
              method: "item/completed",
              params: { threadId, turnId: "not-confirmed", item: image("other_turn") },
            });
            receive({
              method: "item/completed",
              params: { threadId: "other-thread", turnId, item: image("other_thread") },
            });
            receive({
              method: "item/started",
              params: { threadId, turnId, item: image("only_started") },
            });
            receive({ method: "item/completed", params: { threadId, turnId, item: image() } });
          });
        throw new Error(`Unexpected: ${method}`);
      },
      async close() {},
    };
  });
  const session = await openConversation({ workspace, onEvent, artifactReceipts });
  const sent = session.sendMessage("Make a fixture");
  expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(["thread"]);
  finish(turnId);
  await vi.waitFor(() =>
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
      "thread",
      "turn",
      "generatedArtifact",
    ]),
  );
  receive({ method: "item/completed", params: { threadId, turnId, item: image() } });
  receive({
    method: "turn/completed",
    params: { threadId, turn: { id: turnId, status: "completed" } },
  });
  await sent;
  receive({ method: "item/completed", params: { threadId, turnId, item: image("too_late") } });
  await session.close();
  expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
    "thread",
    "turn",
    "generatedArtifact",
    "completed",
  ]);
  const newReceipts = createArtifactReceipts(path);
  const event = preview(image())!.event;
  const restored = await openConversation({
    workspace,
    resumeThreadId: threadId,
    onEvent,
    artifactReceipts: newReceipts,
  });
  expect(restored.history[0].events).toEqual([event, expect.objectContaining({ type: "message" })]);
  await restored.close();
  const observeDisplay = vi.fn();
  const read = await readProjectThreadHistory(
    workspace,
    undefined,
    new AbortController().signal,
    threadId,
    true,
    [],
    newReceipts,
    observeDisplay,
  );
  expect(observeDisplay).toHaveBeenCalledExactlyOnceWith({
    model: "history-model",
    effort: "medium",
  });
  expect(read).toEqual(restored.history);
  const context = { workspace, artifactReceipts: newReceipts };
  expect(readHistory(threadId, history([image()]))[0].events).toEqual([]);
  expect(readHistory(threadId, history([image()], "wrong-turn"), context)[0].events).toEqual([]);
  expect(
    readHistory("wrong-thread", history([image("call_1", "wrong-thread")]), context)[0].events,
  ).toEqual([]);
  expect(
    readHistory(threadId, history([image()]), { ...context, workspace: `${workspace}-changed` })[0]
      .events,
  ).toEqual([]);
  const changed = { ...image(), result: fixturePng({ red: 3 }) };
  expect(newReceipts.remember(workspace, preview(changed)!)).toBe(false);
  expect(readHistory(threadId, history([changed]), context)[0].events).toEqual([]);
  expect(readHistory(threadId, history([image(), image()]), context)[0].events).toEqual([event]);
});
