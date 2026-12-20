import { randomUUID } from "node:crypto";
import { list, object, string, type Tool, type Fields } from "./chatRequest.ts";

// Accounting is optional; malformed metadata must not discard a valid answer.
function metadata(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function usage(value: unknown) {
  if (!metadata(value)) return;
  const data = value;
  const count = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  const input = count(data.prompt_tokens),
    output = count(data.completion_tokens);
  if (input === undefined || output === undefined) return;
  const cached = count(
    metadata(data.prompt_tokens_details) && data.prompt_tokens_details.cached_tokens,
  );
  const reasoning = count(
    metadata(data.completion_tokens_details) && data.completion_tokens_details.reasoning_tokens,
  );
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: count(data.total_tokens) ?? input + output,
    input_tokens_details: cached === undefined ? undefined : { cached_tokens: cached },
    output_tokens_details: reasoning === undefined ? undefined : { reasoning_tokens: reasoning },
  };
}

// Event boundaries are independent of UTF-8 and HTTP chunk boundaries.
async function* dataFrames(source: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let line = "",
    data = "",
    skipLf = false,
    frameBytes = 0;
  function append(bytes: Uint8Array) {
    frameBytes += bytes.byteLength;
    if (frameBytes > 2 * 1024 * 1024) throw Error("Oversized SSE frame");
    line += decoder.decode(bytes, { stream: true });
  }
  let totalBytes = 0;
  for await (const chunk of source) {
    if ((totalBytes += chunk.byteLength) > 16 * 1024 * 1024) throw Error("Oversized stream");
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      if (skipLf) {
        skipLf = false;
        if (byte === 10) {
          start = i + 1;
          continue;
        }
      }
      if (byte !== 10 && byte !== 13) continue;
      skipLf = byte === 13;
      append(chunk.subarray(start, i));
      line += decoder.decode();
      start = i + 1;
      if (!line) {
        frameBytes = 0;
        if (data.trim()) yield data.trim();
        data = "";
      } else {
        if (line.startsWith("data:")) data += line.slice(5).trimStart() + "\n";
        line = "";
      }
    }
    if (start < chunk.length) append(chunk.subarray(start));
  }
  line += decoder.decode();
  // Only the explicit terminator may be accepted without a final blank line.
  if ((!line && data.trim() === "[DONE]") || (!data && /^data:\s*\[DONE\]\s*$/.test(line)))
    yield "[DONE]";
  throw Error("Incomplete stream");
}

type Call = { id: string; name: string; args: string };
function completedCalls(calls: Map<number, Call>, registry: Map<string, Tool>) {
  const ids = new Set<string>();
  return Array.from({ length: calls.size }, (_, i) => {
    const call = calls.get(i);
    if (!call?.id || ids.has(call.id)) throw Error("Invalid tool ID");
    ids.add(call.id);
    const tool = registry.get(call.name);
    if (!tool) throw Error("Undeclared tool");
    const params = object(JSON.parse(call.args));
    const common = {
      id: `fc_${randomUUID()}`,
      call_id: call.id,
      name: tool.name,
      namespace: tool.namespace,
      status: "completed",
    };
    return tool.custom
      ? { ...common, type: "custom_tool_call", input: string(params.input) }
      : { ...common, type: "function_call", arguments: call.args };
  });
}
function message(id: string, text: string) {
  return {
    type: "message",
    id,
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
}
// Non-streaming clients (e.g. PR drafts) only accept complete plain text.
export async function chatTextResponse(body: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    if ((bytes += chunk.byteLength) > 256 * 1024) throw Error("Oversized response");
    chunks.push(chunk);
  }
  const data = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  const choices = list(data.choices),
    choice = object(choices[0]),
    msg = object(choice.message);
  if (
    data.error ||
    choices.length !== 1 ||
    choice.finish_reason !== "stop" ||
    list(msg.tool_calls ?? []).length ||
    msg.function_call ||
    msg.refusal
  )
    throw Error("Incomplete text");
  return Response.json({
    id: `resp_${randomUUID()}`,
    status: "completed",
    output: [message(`msg_${randomUUID()}`, string(msg.content))],
    usage: usage(data.usage),
  });
}
async function* events(
  source: ReadableStream<Uint8Array>,
  registry: Map<string, Tool>,
  constraints: Fields,
) {
  const id = `resp_${randomUUID()}`,
    msg = `msg_${randomUUID()}`;
  const calls = new Map<number, Call>();
  let text = "",
    finished = false,
    tokens: ReturnType<typeof usage>;
  yield { type: "response.created", response: { id, status: "in_progress" } };
  for await (const data of dataFrames(source)) {
    if (data === "[DONE]") {
      if (!finished || (!text && !calls.size)) throw Error("Missing finish reason");
      if (
        (constraints.parallel_tool_calls === false && calls.size > 1) ||
        (!calls.size &&
          (constraints.tool_choice === "required" || metadata(constraints.tool_choice)))
      )
        throw Error("Invalid tool selection");
      // Validate every call before exposing any executable item to Codex.
      const tools = completedCalls(calls, registry);
      let index = 0;
      if (text) {
        yield {
          type: "response.output_text.done",
          item_id: msg,
          output_index: 0,
          content_index: 0,
          text,
        };
        yield {
          type: "response.output_item.done",
          output_index: index++,
          item: message(msg, text),
        };
      }
      for (const item of tools) {
        yield {
          type: "response.output_item.added",
          output_index: index,
          item: {
            ...item,
            status: "in_progress",
            ...(item.type === "function_call" ? { arguments: "" } : { input: "" }),
          },
        };
        yield { type: "response.output_item.done", output_index: index++, item };
      }
      yield { type: "response.completed", response: { id, status: "completed", usage: tokens } };
      return;
    }
    const chunk = object(JSON.parse(data));
    if (chunk.error) throw Error("Upstream error");
    if (chunk.usage) tokens = usage(chunk.usage) ?? tokens;
    const choices = list(chunk.choices);
    if (!choices.length) continue;
    const choice = object(choices[0]),
      delta = object(choice.delta ?? {});
    if (
      finished ||
      choices.length !== 1 ||
      (choice.index ?? 0) !== 0 ||
      delta.refusal ||
      delta.function_call
    )
      throw Error("Invalid delta");
    if (delta.content) {
      const part = string(delta.content);
      if (!text)
        yield {
          type: "response.output_item.added",
          output_index: 0,
          item: { type: "message", id: msg, status: "in_progress", role: "assistant", content: [] },
        };
      text += part;
      yield {
        type: "response.output_text.delta",
        item_id: msg,
        output_index: 0,
        content_index: 0,
        delta: part,
      };
    }
    for (const raw of list(delta.tool_calls ?? [])) {
      const call = object(raw),
        fn = object(call.function ?? {}),
        index = call.index;
      if (
        typeof index !== "number" ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= 128 ||
        (call.type && call.type !== "function")
      )
        throw Error("Invalid tool");
      const value = calls.get(index) ?? { id: "", name: "", args: "" };
      value.id += string(call.id ?? "");
      value.name += string(fn.name ?? "");
      value.args += string(fn.arguments ?? "");
      if (value.id.length > 512 || value.name.length > 64 || value.args.length > 4 * 1024 * 1024)
        throw Error("Oversized tool");
      calls.set(index, value);
    }
    if (choice.finish_reason != null) {
      if (choice.finish_reason !== (calls.size ? "tool_calls" : "stop"))
        throw Error("Incomplete choice");
      finished = true;
    }
  }
}
export function chatStream(
  source: ReadableStream<Uint8Array>,
  registry: Map<string, Tool>,
  abort: () => void,
  constraints: Fields = {},
) {
  const iterator = events(source, registry, constraints),
    encoder = new TextEncoder();
  let sequence = 0,
    cancelled = false;
  function frame(event: Fields) {
    return encoder.encode(
      `event: ${string(event.type)}\ndata: ${JSON.stringify({ ...event, sequence_number: sequence++ })}\n\n`,
    );
  }
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await iterator.next();
          if (cancelled) return;
          if (chunk.done) controller.close();
          else controller.enqueue(frame(chunk.value));
        } catch {
          if (cancelled) return;
          abort();
          controller.enqueue(
            frame({
              type: "response.failed",
              response: {
                status: "failed",
                error: {
                  code: "upstream_error",
                  message: "Chat Completions 响应不完整或格式不兼容。",
                },
              },
            }),
          );
          controller.close();
        }
      },
      async cancel() {
        cancelled = true;
        abort();
        await iterator.return(undefined);
      },
    }),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } },
  );
}
