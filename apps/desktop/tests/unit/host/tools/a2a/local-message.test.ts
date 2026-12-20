import { createStreamReader } from "@host/tools/a2a/localStream.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { sendLocalAgentMessage } from "@host/tools/a2a/localMessage.ts";

const url = "http://localhost:41242/";
function request(signal = new AbortController().signal) {
  return sendLocalAgentMessage({
    port: 41242,
    bearer: "fixture",
    text: "sum",
    signal,
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
});
test.each(["completed", "failed", "input-required", "working"])(
  "preserves task state %s without replaying",
  async (state) => {
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      expect(options.redirect).toBe("error");
      if (!options.body) return Response.json({ name: "Local", url, protocolVersion: "0.3.0" });
      if (typeof options.body !== "string") throw Error("Expected JSON");
      const { method, id } = JSON.parse(options.body);
      expect(method).toBe("message/send");
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: { kind: "task", id: "one", status: { state } },
      });
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(request()).resolves.toMatchObject({ state, taskId: "one" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);
test("rejects a card pointing outside the requested origin before dispatch", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ name: "Other", url: "http://localhost:41243/", protocolVersion: "0.3.0" }),
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(request()).rejects.toThrow("Unexpected local");
  expect(fetcher).toHaveBeenCalledOnce();
});
test("rejects another request's receipt without retrying", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ name: "Local", url, protocolVersion: "0.3.0" }))
    .mockResolvedValueOnce(
      Response.json({
        jsonrpc: "2.0",
        id: "other",
        result: { kind: "task", id: "one", status: { state: "completed" } },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  await expect(request()).rejects.toThrow("Invalid A2A receipt");
  expect(fetcher).toHaveBeenCalledTimes(2);
});
test("cancellation during discovery prevents dispatch", async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async () => {
    controller.abort();
    return Response.json({ name: "Local", url, protocolVersion: "0.3.0" });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(request(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher).toHaveBeenCalledOnce();
});
test.each([
  ["TASK_STATE_COMPLETED", "completed"],
  ["TASK_STATE_INPUT_REQUIRED", "input-required"],
  ["TASK_STATE_FAILED", "failed"],
])("1.0 SendMessage unwraps %s", async (raw, state) => {
  const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
    if (!options.body)
      return Response.json({
        name: "Local",
        supportedInterfaces: [{ protocolVersion: "1.0", protocolBinding: "JSONRPC", url }],
      });
    if (typeof options.body !== "string") throw Error("expected JSON");
    const request = JSON.parse(options.body);
    expect(request).toMatchObject({
      method: "SendMessage",
      params: { message: { role: "ROLE_USER", parts: [{ text: "sum" }] } },
    });
    return Response.json({
      jsonrpc: "2.0",
      id: request.id,
      result: { task: { id: "one", status: { state: raw } } },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(request()).resolves.toMatchObject({ taskId: "one", state });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("stream appends to the working task snapshot", () => {
  const read = createStreamReader(true);
  const artifact = (text: string) => ({ artifactId: "part", parts: [{ text }] });
  const status = { state: "TASK_STATE_WORKING" };
  expect(read({ task: { id: "one", status, artifacts: [artifact("first")] } }).text).toBe("first");
  expect(
    read({ artifactUpdate: { taskId: "one", append: true, artifact: artifact(" second") } }).text,
  ).toBe("first second");
});
