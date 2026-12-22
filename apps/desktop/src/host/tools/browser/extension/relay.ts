import type { ViewportPoint } from "../interaction.ts";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { maxMessageBytes, pipeName } from "../../../../../native/chromium/bridge.mjs";
import { record } from "../request.ts";

export type ExtensionBinding = {
  shareId: string;
  tabId: number;
  documentId: string;
  generation: number;
  url: string;
};
type InputTarget = { selector: string; expectedLabel: string; expectedRole: string };
export type ExtensionRelayRequest =
  | { op: "identity"; shareId?: never; tabId?: never }
  | { op: "identity"; shareId: string; tabId: number }
  | { op: "list_tabs" | "group_status"; shareId: string }
  | { op: "revoke"; shareId: string }
  | ({ op: "read" | "diagnostics" | "capture_screenshot" } & ExtensionBinding)
  | ({ op: "controls"; controlOffset?: number } & ExtensionBinding)
  | ({ op: "wait_for_element"; selector: string } & ExtensionBinding)
  | ({ op: "open_url"; targetUrl: string } & ExtensionBinding)
  | ({ op: "scroll"; text: "up" | "down" } & ExtensionBinding)
  | ({ op: "click_at_xy"; viewportId: string } & ExtensionBinding & ViewportPoint)
  | ({ op: "drag" | "move_path"; viewportId: string; path: ViewportPoint[] } & ExtensionBinding)
  | ({ op: "click" | "hover" | "choose_file" | "inspect_styles" } & ExtensionBinding & InputTarget)
  | ({ op: "fill" | "select_option"; text: string } & ExtensionBinding & InputTarget)
  | ({ op: "press_key"; key: string } & ExtensionBinding & InputTarget);
export const isExtensionShareId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export type ExtensionReply =
  | { ok: true; value: unknown }
  | { ok: false; error: string; shareId?: string };
export type ExtensionRelay = (
  request: ExtensionRelayRequest,
  signal: AbortSignal,
  onDispatch?: () => void,
) => Promise<ExtensionReply>;

// Distinguish absence before connecting from loss of a reply after connecting.
export class ExtensionRelayUnavailable extends Error {}
export class ExtensionRelayDisconnected extends Error {}

export function createExtensionRelay(address = pipeName(), timeout = 8_000): ExtensionRelay {
  return async (request, signal, onDispatch) => {
    signal.throwIfAborted();
    if (process.platform !== "win32") throw new ExtensionRelayUnavailable();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const socket = createConnection(address);
      let bytes = 0;
      let connected = false;
      let settled = false;
      const chunks: Buffer[] = [];
      const finish = (error?: unknown, reply?: ExtensionReply) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        socket.destroy();
        if (reply) resolve(reply);
        else reject(error);
      };
      const abort = () => finish(signal.reason);
      const timer = setTimeout(() => finish(new Error("Shared Chrome relay timed out")), timeout);
      socket.once("connect", () => {
        connected = true;
        if (signal.aborted || settled) return;
        try {
          socket.write(JSON.stringify({ id, ...request }) + "\n");
        } catch (error) {
          finish(error);
          return;
        }
        onDispatch?.();
      });
      socket.once("error", (error: NodeJS.ErrnoException) => {
        finish(
          !connected && (error.code === "ENOENT" || error.code === "ECONNREFUSED")
            ? new ExtensionRelayUnavailable()
            : connected && (error.code === "ECONNRESET" || error.code === "EPIPE")
              ? new ExtensionRelayDisconnected()
              : error,
        );
      });
      socket.once("close", () => finish(new ExtensionRelayDisconnected()));
      socket.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxMessageBytes + 1) return finish(new Error("Shared Chrome reply too large"));
        chunks.push(chunk);
        if (!chunk.includes(10)) return;
        try {
          const packet = Buffer.concat(chunks, bytes);
          if (packet.indexOf(10) !== bytes - 1)
            throw new Error("Unexpected shared Chrome reply data");
          const json: unknown = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(packet),
          );
          if (!record(json) || json.id !== id) throw new Error("Invalid shared Chrome reply ID");
          if (json.ok === true && Object.hasOwn(json, "value"))
            finish(undefined, { ok: true, value: json.value });
          else if (json.ok === false && typeof json.error === "string")
            finish(undefined, {
              ok: false,
              error: json.error,
              ...(request.op === "identity" &&
                json.error === "paused" &&
                isExtensionShareId(json.shareId) && { shareId: json.shareId }),
            });
          else throw new Error("Invalid shared Chrome reply");
        } catch (error) {
          finish(error);
        }
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  };
}
