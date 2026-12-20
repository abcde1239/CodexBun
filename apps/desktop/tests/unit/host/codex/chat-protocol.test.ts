import { expect, it, vi } from "vite-plus/test";
import { chatRequest } from "../../../../src/host/codex/protocols/chatRequest.ts";
import { chatStream, chatTextResponse } from "../../../../src/host/codex/protocols/chatResponse.ts";
import {
  providerSnapshot,
  connectProvider,
} from "../../../../src/host/codex/providers/providerLaunch.ts";
const tool = { type: "function", name: "read" };
const base = { model: "fixture", input: "hello", tools: [tool], stream: true };
const frame = (delta: unknown, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\r\n\r\n`;
const call = (index: number, name: string, args: string, id = `call_${index}`) => ({
  index,
  id,
  function: { name, arguments: args },
});
async function read(raw: string, registry = chatRequest(base).registry) {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (const byte of new TextEncoder().encode(raw)) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  const response = await chatStream(source, registry, () => {}).text();
  return response
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)));
}
it("leaves legacy profiles on the direct Responses path", () => {
  const p = providerSnapshot(
    {
      name: "demo",
      id: "demo",
      baseUrl: "https://example.org/v1",
      model: "demo",
      models: ["demo"],
    },
    "test",
  );
  expect(p.protocol).toBe("responses");
  expect(connectProvider(p)).toMatchObject({ baseUrl: p.baseUrl, close: undefined });
});
it("decodes UTF-8, CRLF, separate usage and a final marker without blank line", async () => {
  const events = await read(
    frame({ content: "你好" }, "stop") +
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":1}}}\r\n\r\ndata: [DONE]',
  );
  expect(events.map((e) => e.type)).toEqual([
    "response.created",
    "response.output_item.added",
    "response.output_text.delta",
    "response.output_text.done",
    "response.output_item.done",
    "response.completed",
  ]);
  expect(events[2].delta).toBe("你好");
  expect(events.at(-1).response.usage).toMatchObject({
    total_tokens: 5,
    input_tokens_details: { cached_tokens: 1 },
  });
});
it("round trips parallel namespaced tools, custom input and image results", async () => {
  const tools = [
    ...["a", "b"].map((name) => ({ type: "namespace", name, tools: [tool] })),
    { type: "custom", name: "patch" },
  ];
  const { registry } = chatRequest({ ...base, tools });
  const [a, b] = [...registry.keys()];
  expect(a).not.toBe(b);
  const events = await read(
    frame({ tool_calls: [call(1, b!, "{}"), call(0, a!, "{")] }) +
      frame(
        { tool_calls: [call(0, "", "}", ""), call(2, "patch", '{"input":"edit"}')] },
        "tool_calls",
      ) +
      "data: [DONE]\n\n",
    registry,
  );
  const items = events.filter((e) => e.type === "response.output_item.done").map((e) => e.item);
  expect(items).toMatchObject([
    { namespace: "a", name: "read" },
    { namespace: "b", name: "read" },
    { type: "custom_tool_call", input: "edit" },
  ]);
  const input = [
    ...items,
    ...items.map((item, i) => ({
      type: i === 2 ? "custom_tool_call_output" : "function_call_output",
      call_id: item.call_id,
      output: i ? "ok" : [{ type: "input_image", image_url: "data:image/png;base64,AA==" }],
    })),
  ];
  expect(chatRequest({ ...base, tools, input }).request.messages).toMatchObject([
    {
      role: "assistant",
      tool_calls: [
        { function: { name: a } },
        { function: { name: b } },
        { function: { name: "patch" } },
      ],
    },
    { role: "tool" },
    { role: "tool" },
    { role: "tool" },
    { role: "user", content: [{ type: "text" }, { type: "image_url" }] },
  ]);
});
it.each([
  ["unknown", [call(0, "missing", "{}")]],
  ["partial", [call(0, "read", "{")]],
  ["duplicate", [call(0, "read", "{}"), call(1, "read", "{}", "call_0")]],
  ["missing done", [call(0, "read", "{}")]],
  ["length", [call(0, "read", "{}")]],
] as const)("rejects %s without publishing executable calls", async (reason, tool_calls) => {
  const events = await read(
    frame({ tool_calls }, reason === "length" ? "length" : "tool_calls") +
      (reason === "missing done" ? "" : "data: [DONE]\n\n"),
  );
  expect(events.map((e) => e.type)).toEqual(["response.created", "response.failed"]);
});
it("rejects orphan outputs and provider-side continuations", () => {
  expect(() =>
    chatRequest({
      ...base,
      input: [{ type: "function_call_output", call_id: "x", output: "bad" }],
    }),
  ).toThrow();
  expect(() => chatRequest({ ...base, previous_response_id: "x" })).toThrow();
});
it("only accepts complete text for non-streaming drafts", async () => {
  const draft = (message: unknown) =>
    chatTextResponse(Response.json({ choices: [{ message, finish_reason: "stop" }] }).body!);
  expect(await (await draft({ content: "draft" })).json()).toMatchObject({
    output: [{ content: [{ text: "draft" }] }],
  });
  await expect(draft({ content: "draft", tool_calls: [{}] })).rejects.toThrow();
});
it("propagates reader cancellation while awaiting the next chunk", async () => {
  const abort = vi.fn();
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      abort.mockImplementation(() => c.error(Error("aborted")));
    },
  });
  const reader = chatStream(source, new Map(), abort).body!.getReader();
  await reader.read();
  const pending = reader.read();
  await reader.cancel();
  expect((await pending).done).toBe(true);
  expect(abort).toHaveBeenCalledOnce();
});
it("keeps confirmed output when optional token metadata is malformed", async () => {
  const events = await read(
    frame({ content: "ok" }, "stop") +
      'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":3,"prompt_tokens_details":[]}}\n\ndata: [DONE]\n\n',
  );
  expect(events.at(-1)).toMatchObject({
    type: "response.completed",
    response: { usage: { total_tokens: 8 } },
  });
});
it("accepts empty tool lists in text-only replies but rejects non-array tool payloads", async () => {
  const draft = (tool_calls: unknown) =>
    chatTextResponse(
      Response.json({
        choices: [{ message: { content: "ok", tool_calls }, finish_reason: "stop" }],
      }).body!,
    );
  await expect(draft([])).resolves.toBeInstanceOf(Response);
  await expect(draft(false)).rejects.toThrow();
});
it("rejects a single oversized SSE event even if the delimiter arrives in the same read", async () => {
  const raw = frame({ content: "界".repeat(710000) }, "stop") + "data: [DONE]\n\n";
  const abort = vi.fn();
  const result = await chatStream(new Response(raw).body!, new Map(), abort).text();
  expect(result.includes("response.failed")).toBe(true);
  expect(result.includes("output_text.delta")).toBe(false);
  expect(abort).toHaveBeenCalledOnce();
});
it("handles CR-only SSE boundaries and ignores keepalives without losing UTF-8", async () => {
  const result = await read(
    ":ping\r\r" + frame({ content: "你好" }, "stop").replaceAll("\r\n", "\r") + "data: [DONE]\r\r",
  );
  expect(result.at(-1).type).toBe("response.completed");
  expect(result[2].delta).toBe("你好");
});
it("rejects partial tool streams and never turns an error into an executable call", async () => {
  const rows = await read(
    frame({ tool_calls: [call(0, "read", "{}")] }, "tool_calls") +
      'data: {"error":{"message":"private provider error"}}\n\ndata: [DONE]\n\n',
  );
  expect(rows.map((row) => row.type)).toEqual(["response.created", "response.failed"]);
  expect(JSON.stringify(rows)).not.toContain("private provider error");
});

it.each([
  [
    { parallel_tool_calls: false },
    frame({ tool_calls: [call(0, "read", "{}"), call(1, "read", "{}")] }, "tool_calls"),
  ],
  [{ tool_choice: "required" }, frame({ content: "not a call" }, "stop")],
  [{ tool_choice: tool }, frame({ content: "not a call" }, "stop")],
] as const)(
  "enforces upstream tool constraints %j before releasing executable output",
  async (limits, raw) => {
    const { request, registry } = chatRequest({ ...base, ...limits });
    const output = await chatStream(
      new Response(raw + "data: [DONE]\n\n").body!,
      registry,
      () => {},
      request,
    ).text();
    expect(output).toContain("response.failed");
    expect(output).not.toContain("response.completed");
    expect(output).not.toContain("function_call");
  },
);
