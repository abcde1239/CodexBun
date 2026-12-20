import { randomBytes } from "node:crypto";
import { chatRequest, object } from "./chatRequest.ts";
import { chatStream, chatTextResponse } from "./chatResponse.ts";

function failure(status: number, message: string) {
  return Response.json({ error: { message } }, { status });
}

// Only this App Server receives the loopback token. Never forward its headers upstream.
export function startChatBridge(baseUrl: string, key: string, models: readonly string[]) {
  const token = randomBytes(32).toString("hex");
  const lifetime = new AbortController();
  const allowed = new Set(models);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    maxRequestBodySize: 32 * 1024 * 1024,
    idleTimeout: 240,
    async fetch(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/v1/responses")
        return new Response(null, { status: 404 });
      if (req.headers.get("authorization") !== `Bearer ${token}` || req.headers.has("origin"))
        return new Response(null, { status: 403 });
      let converted: ReturnType<typeof chatRequest>;
      try {
        const body = object(await req.json());
        if (typeof body.model !== "string" || !allowed.has(body.model)) throw Error();
        converted = chatRequest(body);
      } catch {
        return failure(400, "此请求无法转换为 Chat Completions，请检查模型与输入类型。");
      }
      const cancel = new AbortController();
      const signal = AbortSignal.any([
        req.signal,
        lifetime.signal,
        cancel.signal,
        AbortSignal.timeout(15 * 60_000),
      ]);
      try {
        const upstream = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            accept: converted.request.stream ? "text/event-stream" : "application/json",
          },
          body: JSON.stringify(converted.request),
        });
        if (!upstream.ok || !upstream.body) {
          await upstream.body?.cancel();
          return failure(
            upstream.ok ? 502 : upstream.status,
            `Chat Completions 请求失败（HTTP ${upstream.status}）。`,
          );
        }
        return converted.request.stream
          ? chatStream(upstream.body, converted.registry, () => cancel.abort(), converted.request)
          : await chatTextResponse(upstream.body);
      } catch {
        cancel.abort();
        return failure(
          signal.reason?.name === "TimeoutError" ? 504 : 502,
          "Chat Completions 请求未完成。",
        );
      }
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    token,
    close: () => {
      if (!lifetime.signal.aborted) {
        lifetime.abort();
        void server.stop(true);
      }
    },
  };
}
