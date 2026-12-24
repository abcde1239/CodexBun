import { fitsAgentText } from "../../../../shared/conversation/agentText.ts";
import { record, wireState } from "../protocol.ts";
import type { TaskState } from "../protocol.ts";
type InboundTask = { id: string; contextId: string; state: TaskState; answer?: string };
export function inboundCard(url: string) {
  return {
    name: "CodexBun (experimental)",
    description: "Delegated text tasks with a local grant.",
    version: "1",
    supportedInterfaces: [{ url, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: { streaming: true },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      { id: "text", name: "Text task", description: "Process the supplied text.", tags: ["text"] },
    ],
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "Bearer" } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
  };
}
export function parseInput(params: Record<string, unknown>) {
  const m = params.message;
  const config = params.configuration;
  if (
    config !== undefined &&
    (!record(config) ||
      config.pushNotificationConfig !== undefined ||
      (config.returnImmediately !== undefined && typeof config.returnImmediately !== "boolean"))
  )
    return;
  if (
    !record(m) ||
    m.role !== "ROLE_USER" ||
    !validId(m.messageId) ||
    (m.contextId !== undefined && !validId(m.contextId)) ||
    m.taskId !== undefined ||
    !Array.isArray(m.parts) ||
    !m.parts.length ||
    m.parts.length > 64
  )
    return;
  const parts: string[] = [];
  for (const part of m.parts) {
    if (
      !record(part) ||
      Object.keys(part).some((k) => k !== "text" && k !== "mediaType") ||
      (part.mediaType !== undefined && part.mediaType !== "text/plain") ||
      typeof part.text !== "string"
    )
      return;
    parts.push(part.text);
  }
  // Approval and execution must see exactly the same combined input.
  const text = parts.join("");
  if (!text.trim() || !fitsAgentText(text)) return;
  return {
    messageId: m.messageId,
    contextId: m.contextId,
    text,
    immediate: record(config) && config.returnImmediately === true,
  };
}
export function outputMode(configuration: unknown) {
  const modes = record(configuration) ? configuration.acceptedOutputModes : undefined;
  // A2A declares a repeated string field with no presence; [] and omission are equivalent.
  if (modes === undefined) return "accepted";
  if (!Array.isArray(modes) || modes.some((mode) => typeof mode !== "string" || !mode.trim()))
    return "invalid";
  return !modes.length ||
    modes.some((mode: string) => ["text/plain", "text/*", "*/*"].includes(mode.toLowerCase()))
    ? "accepted"
    : "unsupported";
}
export function validId(id: unknown): id is string {
  return typeof id === "string" && !!id.trim() && id.length <= 256;
}
export function snapshot(task: InboundTask) {
  return {
    id: task.id,
    contextId: task.contextId,
    status: { state: wireState(task.state) },
    ...(task.answer
      ? { artifacts: [{ artifactId: task.id, parts: [{ text: task.answer }] }] }
      : {}),
  };
}
export function streamUpdates(task: InboundTask) {
  const { artifacts, status } = snapshot(task);
  const ids = { taskId: task.id, contextId: task.contextId };
  return [
    ...(artifacts ?? []).map((artifact) => ({
      artifactUpdate: { ...ids, artifact, lastChunk: true },
    })),
    { statusUpdate: { ...ids, status } },
  ];
}
