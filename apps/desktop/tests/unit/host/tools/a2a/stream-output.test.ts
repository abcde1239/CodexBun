import { createStreamReader, snapshot } from "@host/tools/a2a/localStream.ts";
import { agentTextBytes } from "@shared/conversation/agentText.ts";
import { expect, test } from "vite-plus/test";

function wire(modern: boolean) {
  const part = (text: string) => (modern ? { text } : { kind: "text", text });
  const artifact = (artifactId: string, text: string) => ({ artifactId, parts: [part(text)] });
  function status(state: string, text?: string) {
    return {
      state: modern ? `TASK_STATE_${state.replaceAll("-", "_").toUpperCase()}` : state,
      ...(text !== undefined && {
        message: { role: modern ? "ROLE_AGENT" : "agent", parts: [part(text)] },
      }),
    };
  }
  const task = (state: string, text?: string, artifacts?: ReturnType<typeof artifact>[]) => ({
    ...(modern ? {} : { kind: "task" }),
    id: "task-1",
    contextId: "context-1",
    status: status(state, text),
    ...(artifacts && { artifacts }),
  });
  return {
    artifact,
    task,
    frame: (value: ReturnType<typeof task>) => (modern ? { task: value } : value),
    update: (state: string, text?: string, final = false) => {
      const value = { taskId: "task-1", status: status(state, text), final };
      return modern ? { statusUpdate: value } : { kind: "status-update", ...value };
    },
    product: (id: string, text: string, append = false) => {
      const value = { taskId: "task-1", artifact: artifact(id, text), append };
      return modern ? { artifactUpdate: value } : { kind: "artifact-update", ...value };
    },
  };
}

for (const modern of [true, false]) {
  const version = modern ? "1.0" : "0.3";
  const { artifact, task, frame, update, product } = wire(modern);

  test.each([
    ["input-required", "Which project?"],
    ["auth-required", "Sign in to continue."],
    ["failed", "The upstream request failed."],
    ["rejected", "The request was refused."],
    ["canceled", "Stopped by the operator."],
  ])(
    `${version} snapshot and status stream prioritize %s over previous progress`,
    (state, message) => {
      const products = [artifact("one", "Draft"), artifact("two", "ETA")];
      const expected = { state, text: `${message}\n\nDraft\n\nETA`, turnEnded: true };
      expect(snapshot(task(state, message, products), modern)).toMatchObject(expected);
      const read = createStreamReader(modern);
      read(frame(task("working", "Fetching inputs…", [products[0]!])));
      read(product("two", "ET"));
      read(product("two", "A", true));
      read(update("working", "Preparing response…"));
      expect(read(update(state, message, true))).toMatchObject({
        ...expected,
        taskId: "task-1",
        contextId: "context-1",
      });
    },
  );

  test(`${version} final snapshot merges retained artifacts by identity without duplicating the status or artifact`, () => {
    const read = createStreamReader(modern);
    read(frame(task("working", "Obsolete progress", [artifact("one", "Old draft")])));
    read(product("two", "Other artifact"));
    read(product("three", "Current question"));
    expect(
      read(frame(task("input-required", "Current question", [artifact("one", "Updated draft")]))),
    ).toMatchObject({
      state: "input-required",
      turnEnded: true,
      text: "Current question\n\nUpdated draft\n\nOther artifact",
    });
    expect(
      snapshot(
        task("failed", "Reason", [artifact("a", " Reason "), artifact("b", "Partial")]),
        modern,
      ).text,
    ).toBe("Reason\n\nPartial");
  });

  test(`${version} a final summary coexists with distinct equal artifacts`, () => {
    const value = task("completed", "Summary", [artifact("a", "same"), artifact("b", "same")]);
    expect(snapshot(value, modern).text).toBe("Summary\nsame\nsame");
    expect(createStreamReader(modern)(frame(value)).text).toBe("Summary\nsame\nsame");
  });

  test(`${version} an empty blocked status with an artifact does not resurrect old working progress`, () => {
    const read = createStreamReader(modern);
    read(update("working", "Old progress"));
    read(product("one", "Draft"));
    expect(read(update("input-required", undefined, true)).text).toBe("Draft");
  });

  test(`${version} validates the combined JSON-encoded output in snapshots and terminal stream events`, () => {
    const large = "\0".repeat(45000);
    expect(() => snapshot(task("failed", large, [artifact("one", `${large}a`)]), modern)).toThrow(
      "Invalid A2A receipt",
    );
    const read = createStreamReader(modern);
    read(product("one", `${large}a`));
    expect(() => read(update("failed", large, true))).toThrow("Invalid A2A receipt");
    const full = createStreamReader(modern);
    full(product("one", `${large}a`));
    expect(() => full(frame(task("failed", large)))).toThrow("Invalid A2A receipt");
  });

  test(`${version} does not combine artifacts across task or context identity`, () => {
    for (const identity of [{ id: "other" }, { contextId: "other" }]) {
      const read = createStreamReader(modern);
      read(frame(task("working", undefined, [artifact("one", "draft")])));
      expect(() => read(frame({ ...task("failed", "Reason"), ...identity }))).toThrow(
        "Invalid A2A receipt",
      );
    }
  });
}

test("legacy working answer chunks survive an empty input-required final when there are no artifacts", () => {
  const { update } = wire(false);
  const read = createStreamReader(false);
  expect(read(update("working", "NET=")).text).toBe("NET=");
  expect(read(update("working", "11")).text).toBe("NET=11");
  expect(read(update("working", "11")).text).toBe("NET=1111");
  expect(read(update("input-required", undefined, true))).toMatchObject({
    text: "NET=1111",
    turnEnded: true,
  });
});

test("legacy non-final input question can be replaced and retained through an empty final", () => {
  const { product, update } = wire(false);
  const read = createStreamReader(false);
  read(update("working", "NET=19"));
  read(product("one", "Draft"));
  expect(read(update("input-required", "Old question"))).toMatchObject({ turnEnded: false });
  expect(read(update("input-required", "Current question"))).toMatchObject({
    turnEnded: false,
    text: "Current question\n\nDraft",
  });
  expect(read(update("input-required", undefined, true))).toMatchObject({
    turnEnded: true,
    text: "Current question\n\nDraft",
  });
});

test("legacy working chunks cannot accumulate past the text budget behind a small artifact", () => {
  const { product, update } = wire(false);
  const read = createStreamReader(false);
  read(product("one", "Draft"));
  read(update("working", "a".repeat(agentTextBytes)));
  expect(() => read(update("working", "one more"))).toThrow("Invalid A2A receipt");
});

test.each([true, false])(
  "multipart artifacts require a baseline, a valid close and unique snapshot IDs (modern=%s)",
  (modern) => {
    const { product, update, frame, task, artifact } = wire(modern);
    const chunk = (append: boolean, lastChunk: boolean) => {
      const value = product("a", "piece", append);
      return "artifactUpdate" in value
        ? { artifactUpdate: { ...value.artifactUpdate, lastChunk } }
        : { ...value, lastChunk };
    };
    const read = createStreamReader(modern);
    expect(() => read(chunk(true, true))).toThrow();
    read(chunk(false, false));
    expect(() => read(update("completed", undefined, true))).toThrow();
    const pending = createStreamReader(modern);
    pending(chunk(false, false));
    pending(product("ready", "finished"));
    expect(pending(update("input-required", "question", true)).text).toBe("question\n\nfinished");
    const complete = createStreamReader(modern);
    complete(chunk(false, false));
    complete(chunk(true, true));
    expect(() => complete(chunk(true, true))).toThrow();
    complete(chunk(false, false));
    expect(complete(frame(task("completed", undefined, [artifact("a", "full")]))).text).toBe(
      "full",
    );
    const duplicate = task("completed", undefined, [
      artifact("a", "first"),
      artifact("a", "other"),
    ]);
    expect(() => snapshot(duplicate, modern)).toThrow();
    expect(() => createStreamReader(modern)(frame(duplicate))).toThrow();
    expect(() =>
      snapshot(
        task(
          "completed",
          undefined,
          Array.from({ length: 65 }, (_, i) => artifact(String(i), "x")),
        ),
        modern,
      ),
    ).toThrow();
  },
);
