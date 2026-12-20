import {
  compareComposerCommands,
  createComposerSearchQueue,
  findComposerToken,
} from "@codexbun/presentation/composer";
import { describe, expect, test } from "vite-plus/test";

const caret = (position: number) => ({ start: position, end: position });

describe("findComposerToken", () => {
  test.each([
    ["/", 0, "/", ""],
    ["first line\n\t /Review-2", 13, "/", "Review-2"],
    ["use $skill", 4, "$", "skill"],
    ["中文＠插件", 2, "@", "插件"],
    ["see：@./src/index.ts", 4, "@", "./src/index.ts"],
    ["(@C:\\src\\index.ts", 1, "@", "C:\\src\\index.ts"],
    ["🙂 @../docs/readme.md", 3, "@", "../docs/readme.md"],
  ])("detects the token at the end of %s", (text, start, trigger, query) => {
    expect(findComposerToken(text, caret(text.length))).toEqual({
      start,
      end: text.length,
      trigger,
      query,
    });
  });

  test.each([
    "details /review",
    "foo@bar",
    "dev@example.com",
    "https://example.com/review",
    "https://user@example.com/path",
    "details ＠dev@example.com",
    "/review_name",
    "／review",
    "＄skill",
  ])("does not trigger at the end of %s", (text) => {
    expect(findComposerToken(text, caret(text.length))).toBeNull();
  });

  test("requires a collapsed selection and, outside editing, the end of a token", () => {
    const text = "@src/index.ts and more";
    expect(findComposerToken(text, { start: 0, end: 13 }, true)).toBeNull();
    expect(findComposerToken(text, caret(4))).toBeNull();
    expect(findComposerToken(text, caret(4), true)).toEqual({
      start: 0,
      end: 4,
      trigger: "@",
      query: "src",
    });
    expect(findComposerToken(text, caret(13))).toEqual({
      start: 0,
      end: 13,
      trigger: "@",
      query: "src/index.ts",
    });
  });

  test("allows inline slash commands when editing, not embedded URLs or email", () => {
    const text = "详见/review rest";
    expect(findComposerToken(text, caret(6))).toBeNull();
    expect(findComposerToken(text, caret(6), true)).toEqual({
      start: 2,
      end: 6,
      trigger: "/",
      query: "rev",
    });
    for (const value of ["https://example.com/review", "dev@example.com"])
      expect(findComposerToken(value, caret(value.length), true)).toBeNull();
  });

  test.each(["/", "@", "$", "＠"])("limits %s queries to 96 characters", (trigger) => {
    const text = trigger + "a".repeat(96);
    expect(findComposerToken(text, caret(text.length))?.query).toHaveLength(96);
    expect(findComposerToken(text + "a", caret(text.length + 1))).toBeNull();
  });
});

describe("compareComposerCommands", () => {
  test("uses the desktop order and keeps uncatalogued commands in input order", () => {
    const catalog = [
      "mcp",
      "side",
      "pet",
      "usage",
      "sketch",
      "plan",
      "review",
      "model",
      "reasoning",
      "new",
      "status",
      "rename",
      "pin",
      "archive",
    ];
    const commands = ["skills", ...catalog.toReversed(), "compact", "plugins"];
    expect(commands.sort((a, b) => compareComposerCommands(a, b, ""))).toEqual([
      ...catalog,
      "skills",
      "compact",
      "plugins",
    ]);
  });

  test("promotes a case-insensitive exact command before applying catalog order", () => {
    expect(["mcp", "side", "model"].sort((a, b) => compareComposerCommands(a, b, "MoDeL"))).toEqual(
      ["model", "mcp", "side"],
    );
    expect(["mcp", "skills"].sort((a, b) => compareComposerCommands(a, b, "skills"))).toEqual([
      "skills",
      "mcp",
    ]);
    expect(compareComposerCommands("mcp", "model", "mo")).toBeLessThan(0);
    expect(compareComposerCommands("MODEL", "model", "model")).toBe(0);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe("createComposerSearchQueue", () => {
  test("runs the first and latest of five rapid searches without overlapping", async () => {
    const queue = createComposerSearchQueue<number>();
    const first = deferred<number>();
    const loaded: number[] = [];
    const requests = [1, 2, 3, 4, 5].map((index) =>
      queue.run(() => {
        loaded.push(index);
        return index === 1 ? first.promise : Promise.resolve(index);
      }),
    );
    const outcomes = Promise.allSettled(requests);
    expect(loaded).toEqual([1]);
    first.resolve(1);
    expect(await outcomes).toEqual([
      { status: "fulfilled", value: 1 },
      ...Array.from({ length: 3 }, () => ({ status: "rejected", reason: expect.any(Error) })),
      { status: "fulfilled", value: 5 },
    ]);
    expect(loaded).toEqual([1, 5]);
  });

  test("closing discards pending work without aborting the active load or closing the queue", async () => {
    const queue = createComposerSearchQueue<string>();
    const first = deferred<string>();
    const active = queue.run(() => first.promise);
    const loaded: string[] = [];
    const load = (query: string) => () => {
      loaded.push(query);
      return Promise.resolve(query);
    };
    const cancelled = expect(queue.run(load("closed picker"))).rejects.toThrow();
    queue.cancelPending();
    queue.cancelPending();
    await cancelled;

    const reopened = queue.run(load("reopened picker"));
    expect(loaded).toEqual([]);
    first.resolve("active result");
    await expect(active).resolves.toBe("active result");
    await expect(reopened).resolves.toBe("reopened picker");
    expect(loaded).toEqual(["reopened picker"]);
  });

  test("drains pending work after rejection and recovers from a synchronous loader failure", async () => {
    const queue = createComposerSearchQueue<string>();
    const first = deferred<string>();
    const firstError = new Error("search failed");
    const secondError = new Error("loader threw");
    const failed = expect(queue.run(() => first.promise)).rejects.toBe(firstError);
    const pending = expect(
      queue.run(() => {
        throw secondError;
      }),
    ).rejects.toBe(secondError);
    first.reject(firstError);
    await Promise.all([failed, pending]);
    await expect(queue.run(() => Promise.resolve("next search"))).resolves.toBe("next search");
  });
});
