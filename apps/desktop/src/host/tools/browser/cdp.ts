import type { Readable, Writable } from "node:stream";
import { DesktopToolError } from "../../platform/toolContract.ts";
import { launchChrome } from "../../platform/windows/browser/chromeSurfaceLaunch.ts";
import { stopped } from "./errors.ts";

const maxFrame = 4 * 1024 * 1024;

type Params = Record<string, unknown>;
export type Send = <T>(
  method: string,
  params?: Params,
  sessionId?: string,
  markDispatched?: () => void,
) => Promise<T>;
type PipeEvent = (method: string, params: Params, sessionId?: string) => void;

export class MissingExecutionContext extends DesktopToolError {
  constructor() {
    super("computer_stopped");
  }
}

export async function openPipe(
  options: { headed: boolean; profile: "fresh" | "saved"; sessionId: string },
  signal: AbortSignal,
  event: PipeEvent,
  markLaunchDispatched?: () => void,
) {
  const { child, exited, markClosing } = await launchChrome("task", signal, options);
  // launchChrome only resolves once the process confirms spawn. Its earlier work is opaque here.
  markLaunchDispatched?.();
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const pending = new Map<
    number,
    {
      sessionId?: string;
      method: string;
      resolve(value: unknown): void;
      reject(error: Error): void;
    }
  >();
  let ended = false;
  let next = 0;
  let tail = "";
  function close() {
    if (ended) return exited;
    ended = true;
    markClosing();
    signal.removeEventListener("abort", close);
    for (const done of pending.values()) done.reject(stopped());
    pending.clear();
    if (child.exitCode !== null) return exited;
    try {
      if (input.destroyed) child.kill();
      else input.end(JSON.stringify({ id: ++next, method: "Browser.close" }) + "\0");
    } catch {
      child.kill();
    }
    const timer = setTimeout(() => child.kill(), 4000);
    void exited.then(() => clearTimeout(timer));
    return exited;
  }
  child.once("exit", close);
  child.on("error", close);
  input.on("error", close);
  output.on("error", close);
  output.once("end", close);
  output.setEncoding("utf8").on("data", (chunk: string) => {
    if (ended) return;
    const frames = (tail + chunk).split("\0");
    tail = frames.pop() ?? "";
    if (tail.length > maxFrame) return void close();
    try {
      for (const frame of frames) {
        if (frame.length > maxFrame) return void close();
        const { id, result, error, method, params, sessionId } = JSON.parse(frame);
        if (
          typeof method === "string" &&
          params &&
          typeof params === "object" &&
          !Array.isArray(params)
        ) {
          event(method, params, typeof sessionId === "string" ? sessionId : undefined);
          continue;
        }
        const done = pending.get(id);
        if (!done) continue;
        pending.delete(id);
        if (error) {
          // This protocol rejection establishes that evaluation never started.
          done.reject(
            done.method === "Runtime.evaluate" &&
              error.code === -32000 &&
              error.message === "Cannot find context with specified id"
              ? new MissingExecutionContext()
              : stopped(),
          );
        } else done.resolve(result);
      }
    } catch {
      void close();
    }
  });
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) void close();
  const send: Send = async <T>(
    method: string,
    params: Params = {},
    sessionId?: string,
    markDispatched?: () => void,
  ) => {
    if (ended || signal.aborted) throw stopped();
    const id = ++next;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { sessionId, method, resolve: (value) => resolve(value as T), reject });
      input.write(
        JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0",
        (error) => {
          if (error) void close();
        },
      );
      markDispatched?.();
    });
  };
  function interruptTab(session: string, error: Error, includeResolution = false) {
    for (const [id, done] of pending) {
      if (
        done.sessionId !== session ||
        (!includeResolution && done.method === "Page.handleJavaScriptDialog")
      )
        continue;
      pending.delete(id);
      done.reject(error);
    }
  }
  return { send, close, interruptTab, exited };
}
