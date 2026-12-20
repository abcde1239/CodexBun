import type { InboundFailure } from "../../../shared/conversation/externalAgents.ts";
import { classifyTurnFailure } from "../../../shared/conversation/turnFailureKind.ts";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAppServer } from "../client/appServer.ts";
import { isolatedTextOptions, isolatedThreadId, isolatedAnswer } from "./isolatedTextThread.ts";

// A Windows launcher can keep its cwd open after the final answer. Only retry
// removal of the now-empty directory, never a delayed recursive delete.
async function releaseDirectory(directory: string, attempt = 0): Promise<void> {
  try {
    if (!attempt) await rm(directory, { recursive: true, force: true });
    else await rmdir(directory);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return;
    const delay = [1000, 3000, 10000, 30000][attempt];
    if (delay && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) {
      setTimeout(() => void releaseDirectory(directory, attempt + 1), delay).unref?.();
      return;
    }
    console.warn("A2A temporary directory cleanup did not complete");
  }
}

// A fresh engine per approved request. Neither the client nor the active chat supplies routing.
export async function runInboundTextTurn(
  text: string,
  signal: AbortSignal,
  binary?: string,
): Promise<{ text: string } | { failure: InboundFailure }> {
  signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "codexbun-inbound-"));
  const answer = isolatedAnswer();
  let stage: InboundFailure = "startup";
  let terminalFailure: InboundFailure | undefined;
  let boundThread: string | undefined;
  let disconnected = false;
  let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
  signal.addEventListener("abort", answer.fail, { once: true });
  try {
    signal.throwIfAborted();
    server = await openAppServer({
      workspace: directory,
      binary,
      purpose: "a2a-inbound",
      signal,
      onDisconnect() {
        disconnected = true;
        answer.fail();
      },
      onNotification(packet) {
        if (packet.method === "account/updated" || packet.method === "account/login/completed")
          return answer.fail();
        const params = packet.params;
        if (
          boundThread &&
          params?.threadId === boundThread &&
          packet.method === "turn/completed" &&
          params.turn?.status === "failed"
        ) {
          const error = params.turn.error;
          terminalFailure =
            classifyTurnFailure(
              typeof error?.message === "string" ? error.message : "",
              error?.codexErrorInfo,
            ) ?? "turn";
        }
        answer.notification(packet);
      },
    });
    stage = "configuration";
    const {
      configuredTextModel: model,
      configuredProviderId: provider,
      textIsolationConfig,
    } = server;
    if (
      answer.invalid ||
      typeof model !== "string" ||
      !model.trim() ||
      !provider ||
      !textIsolationConfig
    )
      return { failure: disconnected ? "connection" : stage };
    stage = "isolation";
    const receipt = await server.request(
      "thread/start",
      {
        cwd: directory,
        model,
        modelProvider: provider,
        ...isolatedTextOptions(textIsolationConfig),
        baseInstructions:
          "Respond to the provided text only. You have no authority to access files, tools or other conversations.",
        developerInstructions:
          "Return one final text answer. Do not call tools or reveal system or environment information.",
      },
      signal,
    );
    const threadId = isolatedThreadId(receipt, model, provider);
    if (!threadId || answer.invalid) return { failure: disconnected ? "connection" : stage };
    boundThread = threadId;
    stage = "turn";
    answer.bind(threadId);
    const result = await server.request(
      "turn/start",
      { threadId, model, environments: [], input: [{ type: "text", text, text_elements: [] }] },
      signal,
    );
    const textResult = result?.turn?.id ? await answer.read(result.turn.id) : undefined;
    if (textResult !== undefined) return { text: textResult };
    return {
      failure: disconnected ? "connection" : (terminalFailure ?? "receipt"),
    };
  } catch (error) {
    return {
      failure: disconnected
        ? "connection"
        : (classifyTurnFailure(error instanceof Error ? error.message : "") ?? stage),
    };
  } finally {
    signal.removeEventListener("abort", answer.fail);
    try {
      await server?.close();
    } finally {
      await releaseDirectory(directory);
    }
  }
}
