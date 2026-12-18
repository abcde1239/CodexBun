import type { CommandActivity, CommandExecutionEvent } from "@shared/conversation/conversation.ts";
import type { Packet } from "../client/appServer.ts";
import { projectCommandFileLabels } from "./commandFileLabels.ts";

function commandActivity(actions: unknown): CommandActivity | undefined {
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > 64) return;
  const [first] = actions as unknown[];
  if (!first || typeof first !== "object" || !("type" in first)) return;
  const { type } = first;
  if (type !== "read" && type !== "listFiles" && type !== "search") return;
  // A compound command can contain unrelated actions. Only describe a uniform run.
  if (
    actions.every(
      (action: unknown) =>
        action &&
        typeof action === "object" &&
        "type" in action &&
        action.type === type &&
        "command" in action &&
        typeof action.command === "string",
    )
  )
    return type;
}

export function readCommandEvent(
  method: string | undefined,
  params: NonNullable<Packet["params"]>,
  threadId: string,
  turnId: string,
  workspace?: string,
): CommandExecutionEvent | undefined {
  if (method === "item/commandExecution/outputDelta") {
    if (typeof params.itemId !== "string" || typeof params.delta !== "string") return;
    return {
      type: "commandOutputDelta",
      threadId,
      turnId,
      itemId: params.itemId,
      delta: params.delta,
    };
  }
  if (method !== "item/started" && method !== "item/completed") return;
  const item = params.item;
  if (item?.type !== "commandExecution") return;
  const { id, command, cwd, status, aggregatedOutput, exitCode } = item;
  if (typeof id !== "string" || typeof command !== "string" || typeof cwd !== "string") return;
  if (
    status !== "inProgress" &&
    status !== "completed" &&
    status !== "failed" &&
    status !== "declined"
  )
    return;
  const activity = commandActivity(item.commandActions);
  const fileSourceLabels =
    method === "item/completed" && status === "completed" && exitCode === 0
      ? projectCommandFileLabels(item.commandActions, cwd, workspace)
      : [];
  return {
    ...(activity ? { activity } : {}),
    ...(fileSourceLabels.length ? { fileSourceLabels } : {}),
    type: method === "item/started" ? "commandStarted" : "commandCompleted",
    threadId,
    turnId,
    itemId: id,
    command,
    cwd,
    status,
    aggregatedOutput: typeof aggregatedOutput === "string" ? aggregatedOutput : null,
    exitCode: typeof exitCode === "number" ? exitCode : null,
  };
}
