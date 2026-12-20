import { chunks, InvalidReceipt, record, unwrap } from "./localTransport.ts";
import { receipt, taskKey, taskState, type TaskState } from "./localMessage.ts";

// SSE frames are UTF-8 and may straddle both network chunks and CRLF pairs.
export async function* frames({ response, id }: { response: Response; id: string }) {
  if (response.headers.get("content-type")?.split(";")[0].trim() !== "text/event-stream") {
    await response.body?.cancel();
    throw new InvalidReceipt();
  }
  let buffer = "",
    count = 0;
  const lines: string[] = [];
  for await (const chunk of chunks(response, 4 * 1024 * 1024)) {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (line.startsWith("data:")) lines.push(line.slice(5).replace(/^ /, ""));
      if (line || !lines.length) continue;
      if (++count > 4096) throw new InvalidReceipt();
      const raw = lines.join("\n");
      lines.length = 0;
      yield unwrap(raw, id);
    }
  }
  // Never accept a partial last frame as a receipt.
}
export type RemoteProgress = {
  taskId?: string;
  contextId?: string;
  state: TaskState | "message";
  text: string;
  turnEnded: boolean;
};
export function agentText(value: unknown, modern: boolean, artifact = false) {
  if (
    !record(value) ||
    !Array.isArray(value.parts) ||
    (!artifact && value.role !== (modern ? "ROLE_AGENT" : "agent"))
  )
    return "";
  return value.parts
    .flatMap((part) =>
      record(part) && typeof part.text === "string" && (modern || part.kind === "text")
        ? [part.text]
        : [],
    )
    .join("");
}
export function snapshot(result: Record<string, unknown>, modern: boolean): RemoteProgress {
  const { state, taskId } = receipt(modern ? { task: result } : result, modern);
  if (!taskId) throw new InvalidReceipt();
  const artifacts = Array.isArray(result.artifacts)
    ? result.artifacts
        .map((a) => agentText(a, modern, true))
        .filter(Boolean)
        .join("\n")
    : "";
  const message = record(result.status) ? agentText(result.status.message, modern) : "";
  return {
    taskId,
    contextId: result.contextId === undefined ? undefined : taskKey(result.contextId),
    state,
    text: artifacts || message,
    turnEnded: ended(state),
  };
}
function ended(state: TaskState | "message") {
  return state !== "submitted" && state !== "working" && state !== "unknown";
}
export function createStreamReader(modern: boolean) {
  let taskId: string | undefined,
    context: string | undefined,
    text = "",
    state: TaskState = "submitted";
  const artifacts = new Map<string, string>();
  let artifactText = "";
  return (raw: Record<string, unknown>): RemoteProgress => {
    const keys = modern
      ? ["task", "message", "statusUpdate", "artifactUpdate"].filter((k) => k in raw)
      : [raw.kind];
    if (keys.length !== 1 || typeof keys[0] !== "string") throw new InvalidReceipt();
    const kind = keys[0];
    const item = modern ? raw[kind] : raw;
    if (!record(item)) throw new InvalidReceipt();
    if (kind === "message") {
      if (taskId) throw new InvalidReceipt();
      const direct = receipt(raw, modern);
      return {
        contextId: item.contextId === undefined ? undefined : taskKey(item.contextId),
        state: direct.state,
        text: agentText(item, modern),
        turnEnded: true,
      };
    }
    const id = taskKey(kind === "task" ? item.id : item.taskId);
    if (taskId && taskId !== id) throw new InvalidReceipt();
    taskId = id;
    if (item.contextId !== undefined) {
      const next = taskKey(item.contextId);
      if (context && context !== next) throw new InvalidReceipt();
      context = next;
    }
    if (kind === "task") {
      const full = snapshot(item, modern);
      if (full.turnEnded)
        return { ...full, contextId: context, text: full.text || artifactText || text };
      if (Array.isArray(item.artifacts)) {
        if (item.artifacts.length > 64) throw new InvalidReceipt();
        artifacts.clear();
        for (const a of item.artifacts) {
          if (!record(a)) throw new InvalidReceipt();
          artifacts.set(taskKey(a.artifactId), agentText(a, modern, true));
        }
        artifactText = Array.from(artifacts.values()).filter(Boolean).join("\n");
      }
      if (record(item.status)) text = agentText(item.status.message, modern) || text;
      state = taskState(item.status, modern);
    } else if (kind === (modern ? "statusUpdate" : "status-update")) {
      state = taskState(item.status, modern);
      const delta = record(item.status) ? agentText(item.status.message, modern) : "";
      if (delta) text += delta;
    } else if (kind === (modern ? "artifactUpdate" : "artifact-update")) {
      if (!record(item.artifact)) throw new InvalidReceipt();
      const key = taskKey(item.artifact.artifactId);
      const value = agentText(item.artifact, modern, true);
      artifacts.set(key, (item.append === true ? (artifacts.get(key) ?? "") : "") + value);
      if (artifacts.size > 64) throw new InvalidReceipt();
      artifactText = Array.from(artifacts.values()).filter(Boolean).join("\n");
    } else throw new InvalidReceipt();
    const output = artifactText || text;
    if (output.length > 262144) throw new InvalidReceipt();
    return {
      taskId,
      contextId: context,
      state,
      text: output,
      turnEnded:
        ended(state) &&
        (modern || item.final === true || !["input-required", "auth-required"].includes(state)),
    };
  };
}
