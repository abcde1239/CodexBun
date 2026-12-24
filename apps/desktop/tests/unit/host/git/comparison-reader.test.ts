import { expect, test, vi } from "vite-plus/test";
import { comparisonReader } from "@host/tools/git/comparisonReader.ts";

const git = vi.hoisted(() => vi.fn());
vi.mock("@host/tools/git/repository.ts", () => ({
  openReadRepo: (file: string) => ({ file, indexArgs: [] }),
}));
vi.mock("@host/tools/git/process.ts", () => ({
  runGit: git,
  GitReadError: class extends Error {},
}));

test("in-flight log reads share only after live HEAD checks within one project generation", async () => {
  const compare = comparisonReader();
  const oid = "a".repeat(40);
  let head = oid;
  const { signal } = new AbortController();
  const gate = Promise.withResolvers<void>();
  const query = { kind: "history", tip: { ref: "HEAD", oid } } as const;
  git.mockImplementation(async (_file, [command]) => {
    if (command === "log") await gate.promise;
    const text =
      command === "log" ? `${oid}\0subject\0` : command === "rev-parse" ? `${head}\n` : "";
    return { code: 0, bytes: new TextEncoder().encode(text), truncated: false };
  });
  const read = (file: string, generation: number) => compare(file, generation, query, signal);
  const pending = [read("A", 1), read("A", 1), read("A", 2), read("B", 2)];
  const calls = (command: string) => git.mock.calls.filter((call) => call[1][0] === command).length;
  await vi.waitFor(() => expect(calls("log")).toBe(3));
  head = "b".repeat(40);
  await expect(read("B", 2)).rejects.toThrow(/失效/);
  expect(calls("rev-parse")).toBe(5);
  expect(git.mock.calls.every((call) => call[4].signal === signal)).toBe(true);
  gate.resolve();
  expect(await Promise.all(pending)).toHaveLength(4);
  head = oid;
  await read("B", 2);
  expect(calls("log")).toBe(4);
});
