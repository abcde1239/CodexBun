import { expect, test } from "vite-plus/test";
import { markWrittenTextSnapshots } from "@host/codex/events/writtenTextSnapshot.ts";

const base = (path: string, diff: string) => ({ path, diff, kind: { type: "add" } });
const item = (changes: unknown[]) => ({
  id: "item",
  type: "fileChange",
  status: "completed",
  changes,
});

test("projects complete text from the add wire shape", () => {
  const raw = base("notes.txt", "hello\n");
  const change = { path: raw.path, diff: raw.diff, operation: "add" as const };
  expect(markWrittenTextSnapshots(item([raw]), [change])).toEqual([
    { ...change, writtenTextSnapshot: true },
  ]);
});

test("rejects unsafe, incomplete and bounded-out add text", () => {
  for (const [path, text] of [
    ["notes.txt", "without final newline"],
    ["CON.txt", "safe\n"],
    ["notes.html", "<p>not supported</p>\n"],
    ["notes.txt", "x\n".repeat(401)],
    ["notes.txt", "x".repeat(64 * 1024) + "\n"],
  ] as const) {
    const change = { path, diff: text, operation: "add" as const };
    expect(markWrittenTextSnapshots(item([base(path, text)]), [change])).toEqual([change]);
  }
});

test("does not mark update, delete, partial item shapes, or duplicate paths", () => {
  const update = {
    path: "notes.txt",
    diff: "@@\n-old\n+new",
    operation: "update" as const,
    movePath: null,
  };
  const deleted = { path: "notes.txt", diff: "old\n", operation: "delete" as const };
  expect(
    markWrittenTextSnapshots(
      item([{ path: "notes.txt", diff: update.diff, kind: { type: "update", move_path: null } }]),
      [update],
    ),
  ).toEqual([update]);
  expect(
    markWrittenTextSnapshots(
      item([{ path: "notes.txt", diff: deleted.diff, kind: { type: "delete" } }]),
      [deleted],
    ),
  ).toEqual([deleted]);
  const raw = base("notes.txt", "ok\n");
  const add = { path: raw.path, diff: raw.diff, operation: "add" as const };
  expect(markWrittenTextSnapshots({ ...item([raw]), extra: true }, [add])).toEqual([add]);
  const duplicate = [
    { path: "notes.txt", diff: "a\n", operation: "add" as const },
    { path: "notes.txt", diff: "b\n", operation: "add" as const },
  ];
  expect(
    markWrittenTextSnapshots(item(duplicate.map((x) => base(x.path, x.diff))), duplicate),
  ).toEqual(duplicate);
});
