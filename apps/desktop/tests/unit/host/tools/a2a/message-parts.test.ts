import { expect, test } from "vite-plus/test";
import { parseInput } from "@host/tools/a2a/server/messages.ts";
import { agentText, createStreamReader } from "@host/tools/a2a/localStream.ts";
import { InvalidReceipt } from "@host/tools/a2a/protocol.ts";
const input = (parts: unknown[]) =>
  parseInput({ message: { messageId: "id", role: "ROLE_USER", parts } });
test("inbound text parts retain whitespace, with one combined budget and no partial acceptance", () => {
  expect(
    input([{ text: "first" }, { text: " ", mediaType: "text/plain" }, { text: "second\n" }])?.text,
  ).toBe("first second\n");
  for (const extra of [
    { url: "file:///no" },
    { data: { x: 1 } },
    { text: "hello", raw: "no" },
    { text: "no", mediaType: "text/html" },
  ])
    expect(input([{ text: "first" }, extra])).toBeUndefined();
  expect(input([{ text: "界".repeat(90000) }, { text: "界".repeat(90000) }])).toBeUndefined();
  expect(input(Array(65).fill({ text: "a" }))).toBeUndefined();
});
test.each([true, false])(
  "structured output stays inert and ordered in direct and streamed responses (modern=%s)",
  (modern) => {
    const parts = [
      { kind: "text", text: "a" },
      { kind: "text", text: "b" },
      { kind: "data", data: { action: "send", score: 0 } },
      { kind: "text", text: "end" },
    ].map(({ kind, ...value }) => (modern ? value : { kind, ...value }));
    const expected = 'ab\n{"action":"send","score":0}\nend';
    expect(agentText({ role: modern ? "ROLE_AGENT" : "agent", parts }, modern)).toBe(expected);
    const event = { taskId: "task", artifact: { artifactId: "item", parts } };
    expect(
      createStreamReader(modern)(
        modern ? { artifactUpdate: event } : { kind: "artifact-update", ...event },
      ).text,
    ).toBe(expected);
  },
);
test("ambiguous modern parts cannot hide a second representation", () => {
  expect(() => agentText({ role: "ROLE_AGENT", parts: [{ text: "ok", data: {} }] }, true)).toThrow(
    InvalidReceipt,
  );
});

test.each([true, false])(
  "status metadata does not become part of the agent answer (modern=%s)",
  (modern) => {
    const read = createStreamReader(modern);
    const frame = (state: string, parts: object[], final = false) => {
      const status = {
        state: modern ? `TASK_STATE_${state.toUpperCase().replaceAll("-", "_")}` : state,
        message: { role: modern ? "ROLE_AGENT" : "agent", parts },
      };
      const event = { taskId: "task", status, final };
      return read(modern ? { statusUpdate: event } : { kind: "status-update", ...event });
    };
    const trace = modern
      ? { data: { internal: "trace" } }
      : { kind: "data", data: { internal: "trace" } };
    expect(frame("working", [trace]).text).toBe("");
    expect(
      frame(
        "input-required",
        [trace, modern ? { text: "answer" } : { kind: "text", text: "answer" }],
        true,
      ).text,
    ).toBe("answer");
  },
);

test.each([true, false])(
  "file metadata survives without passing signed addresses or bytes (modern=%s)",
  (modern) => {
    const uri = "https://example.org/download?private=value";
    const parts = modern
      ? [
          { url: uri, filename: "结果.pdf", mediaType: "application/pdf" },
          { raw: "YQ==", filename: "C:/private/file" },
        ]
      : [
          { kind: "file", file: { uri, name: "结果.pdf", mimeType: "application/pdf" } },
          { kind: "file", file: { bytes: "YQ==", name: "C:/private/file" } },
        ];
    const reply = { role: modern ? "ROLE_AGENT" : "agent", parts };
    const text = agentText(reply, modern);
    expect(text).not.toMatch(/private|YQ==|example.org/);
    expect(text.split("\n").map((line) => JSON.parse(line))).toEqual([
      {
        attachment: "reference",
        filename: "结果.pdf",
        mediaType: "application/pdf",
        contentIncluded: false,
      },
      { attachment: "inline", contentIncluded: false },
    ]);
    expect(agentText(reply, modern, false, false)).toBe("");
  },
);
