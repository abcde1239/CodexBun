import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vite-plus/test";
import type { ConversationEvent, RestoredTurn } from "@shared/conversation/conversation";
import { readCommandEvent } from "@host/codex/events/commandExecution";
import { readHistory } from "@host/codex/threads/history";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";
import {
  projectThreadSummary,
  projectThreadSummarySources,
} from "@renderer/features/threads/utils/threadSummarySources";

const workspacePath = "fixture";
const threadId = "session";
const turnId = "turn-1";
const requestId = "request-1";
const ref = { threadId, turnId };
const hydrate = (turns: RestoredTurn[]) =>
  chatReducer(initialChatState(workspacePath), {
    type: "historyLoaded",
    workspacePath,
    attempt: 0,
    turns,
  });
const submit = () => chatReducer(hydrate([]), { type: "submit", requestId, imageCount: 2 });
const receive = (state: ReturnType<typeof submit>, event: ConversationEvent) =>
  chatReducer(state, { type: "receive", message: { workspacePath, requestId, event } });
function mcp(
  itemId: string,
  server: string,
  status: "inProgress" | "failed" | "completed" | "unknown",
  stage: "started" | "completed" = "completed",
): ConversationEvent {
  return { ...ref, type: "mcpToolCall", itemId, server, tool: "lookup", status, stage };
}

test("live and restored turns expose the same attachment count and successful service labels, not their payloads", () => {
  const started = receive(submit(), { type: "turn", ...ref });
  const live = [
    mcp("m", "gdocs", "inProgress", "started"),
    mcp("m", "gdocs", "completed"),
    { type: "completed", ...ref } as const,
  ].reduce(receive, started);
  const restored = hydrate(
    readHistory(threadId, [
      {
        id: turnId,
        status: "completed",
        items: [
          {
            id: "user",
            type: "userMessage",
            content: [
              { type: "image", url: "private-image-data" },
              { type: "localImage", path: "private-image-path" },
            ],
          },
          {
            id: "m",
            type: "mcpToolCall",
            server: "gdocs",
            tool: "lookup",
            status: "completed",
            result: { secret: "private-tool-payload" },
          },
        ],
      },
    ]),
  );
  const expected = { imageCount: 2, mcpServers: ["gdocs"], fileLabels: [] };
  expect(projectThreadSummarySources(live.turns)).toEqual(expected);
  expect(projectThreadSummarySources(restored.turns)).toEqual(expected);
});

test("an unbound optimistic attachment is not session evidence, even after submission failure", () => {
  const optimistic = submit();
  const partial = receive(optimistic, { type: "thread", threadId });
  const failed = chatReducer(partial, {
    type: "receive",
    message: { workspacePath, requestId, event: { type: "error", message: "no turn" } },
  });
  for (const state of [optimistic, partial, failed])
    expect(projectThreadSummarySources(state.turns)).toEqual({
      imageCount: 0,
      mcpServers: [],
      fileLabels: [],
    });
});

test("ignores text, edits, commands, unfinished calls and anonymous server labels; deduplicates across turns in timeline order", () => {
  const call = (id: string, server: string, status: string) => ({
    id,
    type: "mcpToolCall",
    tool: "lookup",
    server,
    status,
  });
  const turns = hydrate(
    readHistory(threadId, [
      {
        id: "one",
        status: "completed",
        items: [
          {
            id: "u",
            type: "userMessage",
            content: [{ type: "text", text: '"docs/from-picker.md" and https://example.org' }],
          },
          {
            id: "a",
            type: "agentMessage",
            text: "[file](file:///secret) [web](https://example.org/source)",
          },
          {
            id: "cmd",
            type: "commandExecution",
            command: "cat /secret",
            cwd: "/workspace",
            status: "completed",
            aggregatedOutput: "source.txt",
            exitCode: 0,
          },
          {
            id: "f",
            type: "fileChange",
            status: "completed",
            changes: [{ path: "changes.txt", kind: { type: "add" }, diff: "+line" }],
          },
          call("wait", "pending", "inProgress"),
          call("fail", "failed", "failed"),
          call("unknown", "unknown", "unknown"),
          call("anonymous", "secret/path", "completed"),
          call("b", "bravo", "completed"),
        ],
      },
      {
        id: "two",
        status: "interrupted",
        items: [
          call("z", "zulu", "completed"),
          call("b2", "bravo", "completed"),
          { id: "img", type: "userMessage", content: [{ type: "image" }] },
        ],
      },
    ]),
  ).turns;
  expect(projectThreadSummarySources(turns)).toEqual({
    imageCount: 1,
    mcpServers: ["bravo", "zulu"],
    fileLabels: [],
  });
});

function fileFixture(test: { onTestFinished: (cleanup: () => void) => void }) {
  const temp = realpathSync.native(tmpdir());
  const base = mkdtempSync(join(temp, "command-source-"));
  test.onTestFinished(() => {
    const actual = realpathSync.native(base);
    if (actual !== base || dirname(actual) !== temp) throw new Error("Unexpected fixture root");
    rmSync(actual, { recursive: true });
  });
  const workspace = join(base, "project");
  mkdirSync(workspace);
  const nested = join(workspace, "src");
  const neighbor = join(base, "project-next");
  mkdirSync(nested);
  mkdirSync(neighbor);
  return { workspace, nested, neighbor };
}

const read = (path: string) => ({ type: "read", command: "ignored", name: "ignored", path });
function command(cwd: string, commandActions: unknown, id = "cmd") {
  return {
    id,
    type: "commandExecution",
    command: "command-text-is-not-evidence.txt",
    cwd,
    status: "completed",
    exitCode: 0,
    aggregatedOutput: "output-is-not-evidence.txt",
    commandActions,
  };
}

function snapshot(item: ReturnType<typeof command>, workspace?: string, method = "item/completed") {
  return readCommandEvent(method, { item }, threadId, turnId, workspace);
}

test("projects only canonical project files from successful final typed reads", (context) => {
  const { workspace, nested, neighbor } = fileFixture(context);
  const file = join(nested, "guide.md");
  const outside = join(neighbor, "other.md");
  const alias = join(workspace, "alias");
  const linked = join(nested, "linked.md");
  const privateFile = join(nested, ".env.local");
  for (const path of [file, outside, privateFile, join(nested, "tokens.json")])
    writeFileSync(path, "contents are not evidence");
  symlinkSync(neighbor, alias, process.platform === "win32" ? "junction" : "dir");
  linkSync(outside, linked);
  const rejected = [
    read("../../integration/src/guide.md"),
    read(outside),
    read("../../project-next/other.md"),
    read(join(alias, "other.md")),
    read(linked),
    read(privateFile),
    read("tokens.json"),
    read(nested),
    read("missing.md"),
    read("guide.md/"),
    read("guide.md:stream"),
    read("guide\u202e.md"),
    read("file:///src/guide.md"),
    read("\\\\remote\\share\\guide.md"),
    read("x".repeat(2049)),
    { ...read(file), type: "search" },
    { ...read(file), type: "listFiles" },
    { ...read(file), type: "unknown" },
    { type: "read", path: file },
  ];
  expect(snapshot(command(nested, rejected), workspace)).not.toHaveProperty("fileSourceLabels");
  const item = command(nested, [read(file), read("guide.md"), ...rejected]);
  expect(snapshot(item, workspace)).toHaveProperty("fileSourceLabels", ["src/guide.md"]);
  expect(snapshot(item)).not.toHaveProperty("fileSourceLabels");
  expect(snapshot(item, neighbor)).not.toHaveProperty("fileSourceLabels");
  const privateRoot = join(workspace, ".codex");
  mkdirSync(privateRoot);
  writeFileSync(join(privateRoot, "guide.md"), "");
  expect(snapshot(command(privateRoot, [read("guide.md")]), privateRoot)).not.toHaveProperty(
    "fileSourceLabels",
  );
  expect(snapshot({ ...item, cwd: alias }, workspace)).not.toHaveProperty("fileSourceLabels");
  expect(snapshot(item, workspace, "item/started")).not.toHaveProperty("fileSourceLabels");
  for (const status of ["inProgress", "failed", "declined"])
    expect(snapshot({ ...item, status }, workspace)).not.toHaveProperty("fileSourceLabels");
  for (const exitCode of [null, 1, "0"])
    expect(
      readCommandEvent(
        "item/completed",
        { item: { ...item, exitCode } },
        threadId,
        turnId,
        workspace,
      ),
    ).not.toHaveProperty("fileSourceLabels");
  expect(
    snapshot(command(nested, [{ ...read(file), name: undefined }]), workspace),
  ).not.toHaveProperty("fileSourceLabels");
});

test("live final events and restored snapshots produce the same selected-thread labels across turns", (context) => {
  const { workspace } = fileFixture(context);
  for (const name of ["one.md", "two.md", "unrelated.md"]) writeFileSync(join(workspace, name), "");
  const first = command(workspace, [read(join(workspace, "one.md"))]);
  const second = command(workspace, [read("one.md"), read("two.md")]);
  expect(snapshot(first, workspace, "item/started")).toHaveProperty("activity", "read");
  expect(snapshot(first, workspace)).toHaveProperty("activity", "read");
  for (const type of ["listFiles", "search"])
    expect(snapshot(command(workspace, [{ type, command: "fixture" }]))).toHaveProperty(
      "activity",
      type,
    );
  expect(
    snapshot(command(workspace, [read("one.md"), { type: "unknown", command: "fixture" }])),
  ).not.toHaveProperty("activity");
  const started = receive(submit(), { type: "turn", ...ref });
  const liveStart = receive(started, snapshot(first, workspace, "item/started")!);
  expect(projectThreadSummary(liveStart.turns, threadId).sources.fileLabels).toEqual([]);
  const live = receive(liveStart, snapshot(first, workspace)!);
  expect(projectThreadSummary(live.turns, threadId).sources.fileLabels).toEqual(["one.md"]);
  const otherTurn = (id: string, item: ReturnType<typeof command>) => ({
    id,
    status: "completed",
    items: [item],
  });
  const restored = readHistory(threadId, [otherTurn(turnId, first), otherTurn("turn-2", second)], {
    workspace,
  });
  expect(restored[0]?.events[0]).toHaveProperty("activity", "read");
  const foreign = readHistory(
    "other-session",
    [otherTurn(turnId, command(workspace, [read("unrelated.md")]))],
    {
      workspace,
    },
  );
  expect(
    projectThreadSummary(hydrate(restored.slice(0, 1)).turns, threadId).sources.fileLabels,
  ).toEqual(projectThreadSummary(live.turns, threadId).sources.fileLabels);
  expect(
    projectThreadSummary([...hydrate(restored).turns, ...hydrate(foreign).turns], threadId).sources,
  ).toEqual({ imageCount: 0, mcpServers: [], fileLabels: ["one.md", "two.md"] });
});

test("bounds command action scanning and summary file labels", (context) => {
  const { workspace } = fileFixture(context);
  const actions = Array.from({ length: 32 }, (_, i) => read(`file-${i}.md`));
  for (const { path } of actions) writeFileSync(join(workspace, path), "");
  const later = command(workspace, actions.slice(16), "later");
  const restored = readHistory(
    threadId,
    [{ id: turnId, status: "completed", items: [command(workspace, actions), later] }],
    { workspace },
  );
  expect(restored[0]?.events[0]).toHaveProperty(
    "fileSourceLabels",
    actions.slice(0, 16).map(({ path }) => path),
  );
  expect(projectThreadSummary(hydrate(restored).turns, threadId).sources.fileLabels).toEqual(
    actions.slice(0, 24).map(({ path }) => path),
  );
  const unobserved = command(workspace, [...Array.from({ length: 64 }, () => null), actions[0]]);
  expect(snapshot(unobserved, workspace)).not.toHaveProperty("fileSourceLabels");
});
