import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { commandEnvironment } from "../../process/commandEnvironment.ts";
import { parseNativeRpcReply, parseNativeToolReply, type NativeRpcReply } from "./nativeReply.ts";

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const maxNativeReply = 24 * 1024 * 1024;
const maxDeadline = 50_000;

function hasAgentCursor(version: unknown): boolean {
  if (typeof version !== "string") return false;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/.exec(version);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major > 0 || minor > 73 || (minor === 73 && patch >= 7);
}

export function connectNativeTransport(driver: string, signal: AbortSignal, stopped: () => Error) {
  const child: ChildProcessWithoutNullStreams = spawn(driver, ["mcp", "--direct"], {
    cwd: dirname(driver),
    windowsHide: true,
    stdio: "pipe",
    env: {
      ...commandEnvironment(),
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) =>
          /^(?:ALLUSERSPROFILE|PROGRAMDATA|PUBLIC|SYSTEMDRIVE)$/i.test(key),
        ),
      ),
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
      CUA_DRIVER_TELEMETRY_DISABLED: "1",
      CUA_DRIVER_UPDATE_CHECK_DISABLED: "1",
    },
  });
  const session = `codexbun-native-${randomUUID()}`;
  let nextId = 0;
  let pending:
    | { id: number; result: ReturnType<typeof Promise.withResolvers<NativeRpcReply>> }
    | undefined;
  let closed = false;
  let supportsAgentCursor = false;
  let chunks: Buffer[] = [];
  let buffered = 0;

  function close(immediate = false) {
    if (closed) return;
    closed = true;
    pending?.result.reject(stopped());
    if (immediate) child.kill();
    else {
      child.stdin.end();
      const deadline = setTimeout(() => child.kill(), 2_000);
      deadline.unref();
      child.once("close", () => clearTimeout(deadline));
    }
  }

  child.on("error", () => close(true));
  child.stdin.on("error", () => close(true));
  child.on("close", () => close(true));
  child.stderr.resume();
  child.stdout.on("data", (chunk: Buffer) => {
    let position = 0;
    while (!closed && position < chunk.length) {
      const newline = chunk.indexOf(10, position);
      const end = newline === -1 ? chunk.length : newline;
      const piece = chunk.subarray(position, end);
      chunks.push(piece);
      buffered += piece.length;
      if (buffered > maxNativeReply) return close(true);
      if (newline === -1) return;
      try {
        const reply = parseNativeRpcReply(
          JSON.parse(Buffer.concat(chunks, buffered).toString("utf8")),
          pending?.id,
        );
        if (reply && pending) {
          const current = pending;
          pending = undefined;
          current.result.resolve(reply);
        }
      } catch {
        return close(true);
      }
      chunks = [];
      buffered = 0;
      position = end + 1;
    }
  });

  async function request(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    dispatch?: () => void,
  ) {
    if (closed || pending || signal.aborted) throw stopped();
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(maxDeadline)]);
    const abort = () => close(true);
    bounded.addEventListener("abort", abort, { once: true });
    try {
      const id = ++nextId;
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
      const result = Promise.withResolvers<NativeRpcReply>();
      pending = { id, result };
      try {
        child.stdin.write(payload);
      } catch (error) {
        pending = undefined;
        // A synchronous stream error may already have rejected the reply during write().
        void result.promise.catch(() => {});
        close(true);
        throw error;
      }
      // A false return only signals backpressure; the stream still accepted the request.
      dispatch?.();
      const reply = await result.promise;
      if (bounded.aborted || closed) throw stopped();
      return reply;
    } finally {
      bounded.removeEventListener("abort", abort);
    }
  }

  const tool = async (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    dispatch?: () => void,
  ) =>
    parseNativeToolReply(
      await request("tools/call", { name, arguments: { ...args, session } }, signal, dispatch),
    );

  return {
    close,
    tool,
    async moveOverlay(x: number, y: number, signal: AbortSignal) {
      if (!supportsAgentCursor) return;
      const moved = await tool("move_cursor", { x, y, scope: "window" }, signal);
      if (moved.failed) supportsAgentCursor = false;
    },
    async ready() {
      const start = await request(
        "initialize",
        {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "CodexBun", version: "1" },
        },
        signal,
      );
      const server = object(start.result?.serverInfo);
      if (start.error || server.name !== "cua-driver") throw stopped();
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      const started = await tool("start_session", {}, signal);
      if (started.failed) throw stopped();
      // The cursor is usually enabled by default. Only an exact state report for this
      // transport's session can justify changing it; older drivers can decline the tools.
      supportsAgentCursor = hasAgentCursor(server.version);
      if (!supportsAgentCursor) return;
      const cursor = await tool("get_agent_cursor_state", {}, signal);
      if (!cursor.failed && cursor.state.session === session && cursor.state.enabled === false) {
        await tool("set_agent_cursor_enabled", { enabled: true }, signal);
      }
    },
  };
}
