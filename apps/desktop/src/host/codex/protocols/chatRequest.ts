import { createHash } from "node:crypto";

export type Fields = Record<string, unknown>;
export function object(value: unknown): Fields {
  if (!value || Array.isArray(value) || typeof value !== "object") throw Error("Expected object");
  return value as Fields;
}
export function string(value: unknown) {
  if (typeof value !== "string") throw Error("Expected string");
  return value;
}
export function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw Error("Expected array");
  return value;
}
export type Tool = { name: string; namespace?: string; custom: boolean };
// Chat names are flat and limited to 64 characters. Only resolve aliases advertised for this request.
function alias(name: string, namespace?: string) {
  if (!namespace && /^[a-zA-Z0-9_-]{1,64}$/.test(name)) return name;
  const suffix = createHash("sha256")
    .update(JSON.stringify([namespace, name]))
    .digest("hex")
    .slice(0, 12);
  return (
    `${namespace ?? "tool"}_${name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 51) + "_" + suffix
  );
}
function content(value: unknown, images: boolean) {
  if (typeof value === "string") return value;
  const parts = list(value).map((entry) => {
    const part = object(entry);
    if (part.type === "input_text" || part.type === "output_text" || part.type === "text")
      return { type: "text", text: string(part.text) };
    if (images && part.type === "input_image")
      return { type: "image_url", image_url: { url: string(part.image_url), detail: part.detail } };
    throw Error("Unsupported content");
  });
  return parts.every((p) => p.type === "text") ? parts.map((p) => p.text).join("\n") : parts;
}
function messages(body: Fields) {
  const result: Fields[] = [];
  if (body.instructions) result.push({ role: "system", content: string(body.instructions) });
  const input =
    typeof body.input === "string" ? [{ role: "user", content: body.input }] : list(body.input);
  const pending = new Set<string>();
  const images: Fields[] = [];
  for (const entry of input) {
    const item = object(entry);
    if (item.type === "reasoning") continue;
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      const id = string(item.call_id);
      if (!id || pending.has(id)) throw Error("Invalid tool ID");
      const call = {
        id,
        type: "function",
        function: {
          name: alias(
            string(item.name),
            item.namespace == null ? undefined : string(item.namespace),
          ),
          arguments:
            item.type === "custom_tool_call"
              ? JSON.stringify({ input: string(item.input) })
              : string(item.arguments),
        },
      };
      const last = result.at(-1);
      if (pending.size) {
        if (!Array.isArray(last?.tool_calls)) throw Error("Interleaved tool results");
        last.tool_calls.push(call);
      } else result.push({ role: "assistant", content: null, tool_calls: [call] });
      pending.add(id);
    } else if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      const id = string(item.call_id);
      if (!pending.delete(id)) throw Error("Unmatched tool output");
      // Chat tool messages are text-only. Keep all parallel results adjacent before adding vision input.
      const output = content(item.output, true);
      if (Array.isArray(output)) {
        images.push(
          { type: "text", text: `Images from tool call ${id}:` },
          ...output.filter((p) => p.type === "image_url"),
        );
      }
      result.push({
        role: "tool",
        tool_call_id: id,
        content:
          typeof output === "string"
            ? output
            : output
                .filter((p) => p.type === "text")
                .map((p) => p.text)
                .join("\n"),
      });
      if (!pending.size && images.length) result.push({ role: "user", content: images.splice(0) });
    } else if ((item.type === "message" || item.type === undefined) && !pending.size) {
      const role = item.role === "developer" ? "system" : string(item.role);
      if (!["user", "assistant", "system"].includes(role)) throw Error("Unsupported role");
      result.push({ role, content: content(item.content, role === "user") });
    } else throw Error("Unsupported conversation item");
  }
  if (pending.size) throw Error("Missing tool output");
  return result;
}
export function chatRequest(body: Fields) {
  if (body.previous_response_id || body.conversation) throw Error("Full input required");
  const registry = new Map<string, Tool>();
  const tools: Fields[] = [];
  function register(t: Fields, namespace?: string) {
    if (t.type === "namespace" && !namespace) {
      for (const child of list(t.tools)) register(object(child), string(t.name));
      return;
    }
    // Provider-hosted search and other built-ins are not local function handlers.
    if (t.type !== "function" && t.type !== "custom") return;
    const name = string(t.name),
      key = alias(name, namespace),
      custom = t.type === "custom";
    if (!name || registry.has(key)) throw Error("Ambiguous tool name");
    registry.set(key, { name, namespace, custom });
    const parameters = custom
      ? {
          type: "object",
          properties: { input: { type: "string" } },
          required: ["input"],
          additionalProperties: false,
        }
      : (t.parameters ?? { type: "object", properties: {} });
    tools.push({
      type: "function",
      function: { name: key, description: t.description, parameters },
    });
  }
  for (const tool of list(body.tools ?? [])) register(object(tool));
  const request: Fields = {
    model: string(body.model),
    messages: messages(body),
    stream: body.stream === true,
  };
  if (request.stream) request.stream_options = { include_usage: true };
  if (body.max_output_tokens !== undefined) request.max_tokens = body.max_output_tokens;
  if (body.temperature !== undefined) request.temperature = body.temperature;
  if (body.top_p !== undefined) request.top_p = body.top_p;
  if (body.text) {
    const format = object(body.text).format;
    if (format) {
      const { type, ...rest } = object(format);
      if (type === "json_schema") request.response_format = { type, json_schema: rest };
      else if (type === "json_object") request.response_format = { type };
      else if (type !== "text") throw Error("Unsupported text format");
    }
  }
  if (tools.length) {
    request.tools = tools;
    request.parallel_tool_calls = body.parallel_tool_calls;
    if (body.tool_choice === "none") registry.clear();
    if (typeof body.tool_choice === "object" && body.tool_choice) {
      const choice = object(body.tool_choice),
        name = alias(string(choice.name), choice.namespace ? string(choice.namespace) : undefined);
      if (
        !registry.has(name) ||
        choice.type !== (registry.get(name)?.custom ? "custom" : "function")
      )
        throw Error("Unsupported tool choice");
      for (const key of registry.keys()) if (key !== name) registry.delete(key);
      request.tool_choice = { type: "function", function: { name } };
    } else {
      if (
        body.tool_choice != null &&
        !["auto", "none", "required"].includes(string(body.tool_choice))
      )
        throw Error("Unsupported tool choice");
      request.tool_choice = body.tool_choice ?? "auto";
    }
  } else if (body.tool_choice && !["none", "auto"].includes(string(body.tool_choice)))
    throw Error("Unsupported tool choice");
  return { request, registry };
}
