import { agentTextBytes, fitsAgentText } from "../../../shared/conversation/agentText.ts";
import { chunks, InvalidReceipt, record, unwrap } from "./localTransport.ts";
import { receipt, taskKey, taskState, type TaskState } from "./localMessage.ts";

// SSE frames are UTF-8 and may straddle both network chunks and CRLF pairs.
export async function* frames(
  { response, id }: { response: Response; id: string },
  signal?: AbortSignal,
) {
  if (response.headers.get("content-type")?.split(";")[0].trim() !== "text/event-stream") {
    await response.body?.cancel();
    throw new InvalidReceipt();
  }
  let buffer = "",
    count = 0;
  const lines: string[] = [];
  for await (const chunk of chunks(response, 4 * 1024 * 1024, signal)) {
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
  partial?: boolean;
};
// A file Part is evidence of an attachment, not permission to open a URL.
// Never forward signed URLs, local paths or inline bytes to the model.
function attachment(part: Record<string, unknown>, modern: boolean) {
  const file = modern ? part : part.file;
  if (!record(file)) throw new InvalidReceipt();
  const uri = modern ? file.url : file.uri;
  const bytes = modern ? file.raw : file.bytes;
  if (
    (uri === undefined) === (bytes === undefined) ||
    typeof (uri ?? bytes) !== "string" ||
    uri === null
  )
    throw new InvalidReceipt();
  const name = modern ? file.filename : file.name;
  const type = modern ? file.mediaType : file.mimeType;
  return {
    attachment: uri === undefined ? "inline" : "reference",
    ...(typeof name === "string" &&
      /^[^\\/:?#\p{Cc}\p{Cf}]{1,128}$/u.test(name) && { filename: name }),
    ...(typeof type === "string" &&
      /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(type) && { mediaType: type }),
    contentIncluded: false,
  };
}
export function agentText(value: unknown, modern: boolean, artifact = false, includeData = true) {
  if (
    !record(value) ||
    !Array.isArray(value.parts) ||
    (!artifact && value.role !== (modern ? "ROLE_AGENT" : "agent"))
  )
    return "";
  const blocks: string[] = [];
  let previousData = false;
  for (const part of value.parts) {
    if (!record(part)) continue;
    if (
      modern &&
      ["text", "data", "url", "raw"].filter((key) => Object.hasOwn(part, key)).length > 1
    )
      throw new InvalidReceipt();
    const file = modern ? "url" in part || "raw" in part : part.kind === "file";
    const data = file || (Object.hasOwn(part, "data") && (modern || part.kind === "data"));
    if (data && !includeData) continue;
    if (!data && (typeof part.text !== "string" || (!modern && part.kind !== "text"))) continue;
    if ((previousData || data) && blocks.length) blocks.push("\n");
    if (data) {
      // Render JSON as untrusted content, never as another tool request or URI.
      try {
        blocks.push(JSON.stringify(file ? attachment(part, modern) : part.data));
      } catch {
        throw new InvalidReceipt();
      }
    } else blocks.push(part.text as string);
    previousData = data;
  }
  return blocks.join("");
}
function actionable(state: TaskState) {
  return ["input-required", "auth-required", "failed", "rejected", "canceled"].includes(state);
}

function outputText(state: TaskState, message: string, artifacts: Iterable<string>) {
  const blocks = Array.from(artifacts).filter((text) => text.trim());
  const key = message.trim();
  if (key && (actionable(state) || state === "completed")) {
    // A duplicate status echoes one artifact, not every artifact with equal content.
    const echo = blocks.findIndex((text) => text.trim() === key);
    if (echo >= 0) blocks.splice(echo, 1);
    blocks.unshift(message);
  }
  if (!blocks.length && key) return message;
  return blocks.join(actionable(state) ? "\n\n" : "\n");
}

function statusText(status: unknown, modern: boolean) {
  // Status data can contain tool traces or intermediate inputs, not deliverables.
  return record(status) ? agentText(status.message, modern, false, false) : "";
}

function readArtifacts(raw: unknown, modern: boolean) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 64) throw new InvalidReceipt();
  const seen = new Set<string>();
  return raw.map((artifact) => {
    if (!record(artifact) || !Array.isArray(artifact.parts)) throw new InvalidReceipt();
    const id = artifact.artifactId === undefined ? undefined : taskKey(artifact.artifactId);
    if (id !== undefined) {
      if (seen.has(id)) throw new InvalidReceipt();
      seen.add(id);
    }
    return { id, text: agentText(artifact, modern, true) };
  });
}

export function snapshot(result: Record<string, unknown>, modern: boolean): RemoteProgress {
  const { state, taskId } = receipt(modern ? { task: result } : result, modern);
  if (!taskId) throw new InvalidReceipt();
  const artifacts = readArtifacts(result.artifacts, modern).map(({ text }) => text);
  const text = outputText(state, statusText(result.status, modern), artifacts);
  if (!fitsAgentText(text)) throw new InvalidReceipt();
  return {
    taskId,
    contextId: result.contextId === undefined ? undefined : taskKey(result.contextId),
    state,
    text,
    turnEnded: ended(state),
  };
}
function ended(state: TaskState | "message") {
  return state !== "submitted" && state !== "working" && state !== "unknown";
}
export function createStreamReader(modern: boolean) {
  let taskId: string | undefined,
    context: string | undefined,
    message = "",
    legacyAnswer = "",
    state: TaskState = "submitted";
  const artifacts = new Map<string, string>();
  // An omitted lastChunk is common for single-event artifacts. Only an explicit
  // false opens a multipart sequence; a snapshot replaces its current baseline.
  const chunksById = new Map<string, boolean>();
  function updateStatus(status: unknown, delta: boolean, next = taskState(status, modern)) {
    const value = statusText(status, modern);
    // Only legacy working frames are treated as answer chunks. A current question
    // or failure reason is a separate message, never a suffix of working progress.
    if (!modern && next === "working") {
      if (delta) legacyAnswer += value;
      else if (value.trim()) legacyAnswer = value;
      if (legacyAnswer.length > agentTextBytes) throw new InvalidReceipt();
      message = legacyAnswer;
    } else if (value.trim()) message = value;
    else if (next !== state) message = "";
    state = next;
  }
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
      const messageText = agentText(item, modern);
      if (!fitsAgentText(messageText)) throw new InvalidReceipt();
      return {
        contextId: item.contextId === undefined ? undefined : taskKey(item.contextId),
        state: direct.state,
        text: messageText,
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
    const unkeyed: string[] = [];
    if (kind === "task") {
      const next = taskState(item.status, modern);
      if (item.artifacts !== undefined) {
        if (!ended(next)) {
          artifacts.clear();
          chunksById.clear();
        }
        for (const { id, text } of readArtifacts(item.artifacts, modern)) {
          if (id === undefined) {
            if (!ended(next)) throw new InvalidReceipt();
            unkeyed.push(text);
          } else {
            artifacts.set(id, text);
            chunksById.delete(id);
          }
        }
      }
      updateStatus(item.status, false, next);
    } else if (kind === (modern ? "statusUpdate" : "status-update")) {
      updateStatus(item.status, true);
    } else if (kind === (modern ? "artifactUpdate" : "artifact-update")) {
      if (
        !record(item.artifact) ||
        !Array.isArray(item.artifact.parts) ||
        (item.append !== undefined && typeof item.append !== "boolean") ||
        (item.lastChunk !== undefined && typeof item.lastChunk !== "boolean")
      )
        throw new InvalidReceipt();
      const key = taskKey(item.artifact.artifactId);
      if (item.append && (!artifacts.has(key) || chunksById.get(key) === true))
        throw new InvalidReceipt();
      if (!item.append) chunksById.delete(key);
      if (item.lastChunk !== undefined) chunksById.set(key, item.lastChunk);
      const value = agentText(item.artifact, modern, true);
      artifacts.set(key, (item.append === true ? (artifacts.get(key) ?? "") : "") + value);
    } else throw new InvalidReceipt();
    if (state === "completed" && [...chunksById.values()].includes(false))
      throw new InvalidReceipt();
    const allArtifacts = [...artifacts.values(), ...unkeyed];
    if (
      allArtifacts.length > 64 ||
      allArtifacts.reduce((sum, text) => sum + text.length, 0) > agentTextBytes
    )
      throw new InvalidReceipt();
    const fallback =
      !modern &&
      (state === "completed" || state === "input-required") &&
      !allArtifacts.some((text) => text.trim())
        ? legacyAnswer
        : "";
    // Preserve a pending question without presenting unfinished files as deliverables.
    const deliverables =
      state === "input-required" && chunksById.size
        ? [
            ...Array.from(artifacts, ([id, text]) => (chunksById.get(id) === false ? "" : text)),
            ...unkeyed,
          ]
        : allArtifacts;
    const output = outputText(state, message || fallback, deliverables);
    if (output.length > agentTextBytes || (ended(state) && !fitsAgentText(output)))
      throw new InvalidReceipt();
    return {
      taskId,
      contextId: context,
      state,
      text: output,
      turnEnded:
        ended(state) &&
        (kind === "task" ||
          modern ||
          item.final === true ||
          !["input-required", "auth-required"].includes(state)),
    };
  };
}
