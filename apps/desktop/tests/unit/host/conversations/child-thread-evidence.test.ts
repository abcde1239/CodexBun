import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { readChildEffects, readChildResult } from "@host/codex/threads/childThreadEvidence.ts";

const workspace = resolve("fixture");
function write(id: string, path: string, status = "completed") {
  return {
    id,
    type: "fileChange",
    status,
    changes: [{ path, diff: "private-diff", kind: { type: "add" } }],
  };
}

test("effect records bind the originating item without raw paths, deduplicate and cap history work", () => {
  const overflow = Array.from({ length: 257 }, (_, i) => write(`older-${i}`, `older-${i}.txt`));
  const effects = readChildEffects(
    "child-id",
    [
      { id: "incomplete", itemsView: "summary", items: [write("summary", "untrusted.txt")] },
      {
        id: "turn",
        items: [
          ...overflow,
          write("same", "conflicting-one.txt"),
          write("same", "conflicting-two.txt"),
          write("blocked", "declined.txt", "declined"),
          write("unmapped", join(workspace, "..", "external.txt")),
          write("admitted", "latest.txt"),
        ],
      },
    ],
    workspace,
  );
  expect(effects.summary.coverage).toBe("partial");
  expect(effects.records).toHaveLength(64);
  expect(effects.records[0]).toMatchObject({
    threadId: "child-id",
    turnId: "turn",
    itemId: "admitted",
    kind: "file",
    unmapped: 0,
  });
  expect(effects.records[1]).toMatchObject({
    itemId: "unmapped",
    kind: "file",
    paths: [],
    unmapped: 1,
  });
  expect(
    effects.records.filter(({ itemId }) => ["same", "blocked", "summary"].includes(itemId)),
  ).toEqual([]);
  expect(JSON.stringify(effects.records)).not.toMatch(/latest\.txt|external\.txt|private-diff/);
  expect(readChildEffects("child-id", [{ id: "empty", items: [] }], workspace).summary).toEqual({
    coverage: "complete",
    files: 0,
    tools: 0,
  });
  expect(readChildEffects("child-id", [{ id: "missing" }], workspace).summary).toEqual({
    coverage: "unavailable",
    files: 0,
    tools: 0,
  });
});

test("an effect item duplicated before the scan window does not establish a write", () => {
  const items = [
    write("same", "older.txt"),
    ...Array.from({ length: 255 }, (_, i) => ({ id: `message-${i}`, type: "agentMessage" })),
    write("same", "newer.txt"),
  ];
  const effects = readChildEffects("child-id", [{ id: "turn", items }], workspace);
  expect(effects.summary).toEqual({ coverage: "partial", files: 0, tools: 0 });
  expect(effects.records).toEqual([]);
});

test("only an explicit visible final answer becomes a bounded child result", () => {
  const final = {
    id: "reply",
    type: "agentMessage",
    phase: "final_answer",
    text: "a".repeat(1000),
  };
  expect(readChildResult({ items: [final] })).toEqual({ text: "a".repeat(480), truncated: true });
  expect(readChildResult({ itemsView: "summary", items: [final] })).toBeUndefined();
  expect(readChildResult({ items: [{ ...final, phase: "commentary" }] })).toBeUndefined();
  expect(
    readChildResult({
      items: [final, { ...final, id: "moderated", moderation: { display: { mode: "hide" } } }],
    }),
  ).toBeUndefined();
});
