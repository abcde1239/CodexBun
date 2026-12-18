import type {
  ToolDetailEvent,
  AgentMessagePhase,
  CollabActivityEvent,
  CommandActivity,
  CommandExecutionEvent,
  CommandExecutionStatus,
  ConversationEvent,
  ContextCompactionEvent,
  FileChangeEvent,
  GeneratedArtifactEvent,
  McpToolCallEvent,
} from "./conversation.ts";

type Reply = {
  kind: "reply";
  itemId?: string;
  text: string;
  final: boolean;
  plan?: true;
  phase?: AgentMessagePhase;
};
export type ContextCompactionItem = Pick<ContextCompactionEvent, "itemId" | "status"> & {
  kind: "contextCompaction";
};
export type CommandItem = {
  kind: "command";
  itemId: string;
  command: string;
  cwd: string;
  status: CommandExecutionStatus;
  output: string;
  deferredOutput?: import("./conversation.ts").HistoryOutput;
  exitCode: number | null;
  activity?: CommandActivity;
  fileSourceLabels?: readonly string[];
  final: boolean;
};
export type FileChangeItem = Pick<FileChangeEvent, "itemId" | "changes" | "status"> & {
  kind: "fileChange";
  final: boolean;
};
export type McpItem = Pick<McpToolCallEvent, "itemId" | "server" | "tool" | "status"> & {
  resources?: McpToolCallEvent["resources"];
  detail?: McpToolCallEvent["detail"];
  deferredOutput?: McpToolCallEvent["deferredOutput"];
  kind: "mcpToolCall";
  final: boolean;
};
export type CollabItem = Pick<CollabActivityEvent, "itemId" | "tool" | "status"> & {
  kind: "collabActivity";
  final: boolean;
};
type GeneratedArtifactItem = {
  kind: "generatedArtifact";
  itemId: string;
  final: true;
  artifact: GeneratedArtifactEvent;
};
export type ChatItem =
  | (Omit<ToolDetailEvent, "type" | "threadId" | "turnId" | "delta"> & {
      kind: "toolDetail";
      final: boolean;
    })
  | Reply
  | CommandItem
  | FileChangeItem
  | McpItem
  | CollabItem
  | ContextCompactionItem
  | GeneratedArtifactItem;
type StandaloneItem =
  | Reply
  | GeneratedArtifactItem
  | CollabItem
  | ContextCompactionItem
  | Extract<ChatItem, { kind: "toolDetail" }>;
export type ActivityItem = Exclude<ChatItem, StandaloneItem>;
export type ActivityRun = { kind: "commandGroup"; items: [ActivityItem, ...ActivityItem[]] };

// Keep collab waits and inconclusive/failed results visible without opening a tool group.
export function groupActivityRuns(items: readonly ChatItem[]): (StandaloneItem | ActivityRun)[] {
  const entries: (StandaloneItem | ActivityRun)[] = [];
  let run: ActivityRun | undefined;
  for (const item of items) {
    if (
      item.kind === "reply" ||
      item.kind === "generatedArtifact" ||
      item.kind === "collabActivity" ||
      item.kind === "contextCompaction" ||
      item.kind === "toolDetail"
    ) {
      run = undefined;
      entries.push(item);
    } else if (run) {
      run.items.push(item);
    } else {
      run = { kind: "commandGroup", items: [item] };
      entries.push(run);
    }
  }
  return entries;
}

export function mcpActivityStatus(item: McpItem, turnPending: boolean) {
  return item.status === "inProgress" && (!turnPending || item.final) ? "unknown" : item.status;
}

export function fileActivityStatus(item: FileChangeItem, turnPending: boolean) {
  return item.status === "inProgress" && (!turnPending || item.final) ? "unknown" : item.status;
}
type ItemEvent =
  | ToolDetailEvent
  | CollabActivityEvent
  | ContextCompactionEvent
  | FileChangeEvent
  | GeneratedArtifactEvent
  | McpToolCallEvent
  | CommandExecutionEvent
  | Extract<ConversationEvent, { text: string }>;

export function isItemEvent(event: ConversationEvent): event is ItemEvent {
  return (
    event.type === "toolDetail" ||
    event.type === "message" ||
    event.type === "delta" ||
    event.type === "plan" ||
    event.type === "planDelta" ||
    event.type === "fileChange" ||
    event.type === "generatedArtifact" ||
    event.type === "mcpToolCall" ||
    event.type === "collabActivity" ||
    event.type === "contextCompaction" ||
    event.type === "commandStarted" ||
    event.type === "commandOutputDelta" ||
    event.type === "commandCompleted"
  );
}

export function settleContextCompactions(items: ChatItem[]): ChatItem[] {
  if (!items.some((item) => item.kind === "contextCompaction" && item.status === "running"))
    return items;
  return items.map((item) =>
    item.kind === "contextCompaction" && item.status === "running"
      ? { ...item, status: "unknown" }
      : item,
  );
}

export function reconcileItem(items: ChatItem[], event: ItemEvent): ChatItem[] {
  if (event.type === "toolDetail") {
    const index = items.findIndex(
      (item) => item.kind === "toolDetail" && item.itemId === event.itemId,
    );
    const previous = items[index];
    if (previous?.kind === "toolDetail" && previous.final && event.status === "inProgress")
      return items;
    const { type: _type, threadId: _threadId, turnId: _turnId, delta, ...data } = event;
    const next: ChatItem = {
      ...data,
      kind: "toolDetail",
      text:
        delta && previous?.kind === "toolDetail"
          ? (previous.text + data.text).slice(-32768)
          : data.text,
      final: event.status !== "inProgress",
    };
    return index < 0 ? [...items, next] : items.with(index, next);
  }
  if (event.type === "contextCompaction") {
    const index = items.findIndex(
      (item) => item.kind === "contextCompaction" && item.itemId === event.itemId,
    );
    const previous = items[index];
    if (
      previous?.kind === "contextCompaction" &&
      (previous.status === event.status ||
        previous.status === "completed" ||
        event.status === "running")
    )
      return items;
    const next: ContextCompactionItem = {
      kind: "contextCompaction",
      itemId: event.itemId,
      status: event.status,
    };
    if (index < 0) return [...items, next];
    return items.with(index, next);
  }
  if (event.type === "generatedArtifact") {
    if (items.some((item) => item.kind === "generatedArtifact" && item.itemId === event.itemId))
      return items;
    return [
      ...items,
      { kind: "generatedArtifact", itemId: event.itemId, final: true, artifact: event },
    ];
  }
  const isReply = "text" in event;
  const kind = isReply
    ? "reply"
    : event.type === "fileChange" || event.type === "mcpToolCall" || event.type === "collabActivity"
      ? event.type
      : "command";
  const isPlan = event.type === "plan" || event.type === "planDelta";
  const index = items.findIndex(
    (item) =>
      item.kind === kind &&
      item.itemId === event.itemId &&
      (item.kind !== "reply" || Boolean(item.plan) === isPlan),
  );
  const existing = items[index];
  const previous =
    existing?.kind === "generatedArtifact" || existing?.kind === "contextCompaction"
      ? undefined
      : existing;
  let next: ChatItem;
  if (isReply) {
    const reply = previous?.kind === "reply" ? previous : undefined;
    const final = event.type === "message" || event.type === "plan";
    if (reply?.final && !final) return items;
    const phase = ("phase" in event ? event.phase : undefined) ?? reply?.phase;
    next = {
      kind: "reply",
      itemId: event.itemId,
      ...(isPlan ? { plan: true } : {}),
      ...(phase ? { phase } : {}),
      final,
      text: final ? event.text : (reply?.text ?? "") + event.text,
    };
  } else if (event.type === "fileChange") {
    if (previous?.final && event.stage !== "completed") return items;
    next = {
      kind: "fileChange",
      itemId: event.itemId,
      status: event.status,
      changes: event.changes,
      final: event.stage === "completed",
    };
  } else if (event.type === "mcpToolCall") {
    if (previous?.final && event.stage === "started") return items;
    next = {
      kind: "mcpToolCall",
      itemId: event.itemId,
      server: event.server,
      tool: event.tool,
      ...(event.resources?.length ? { resources: event.resources } : {}),
      ...(event.deferredOutput ? { deferredOutput: event.deferredOutput } : {}),
      detail: event.detail,
      status: event.status,
      final: event.stage === "completed",
    };
  } else if (event.type === "collabActivity") {
    // A known terminal result can resolve unknown, but stale events must not conceal a failure.
    if (
      previous?.kind === "collabActivity" &&
      previous.final &&
      (event.stage === "started" ||
        previous.status === "failed" ||
        previous.status === "interrupted" ||
        event.status === "unknown" ||
        event.status === "inProgress")
    )
      return items;
    next = {
      kind: "collabActivity",
      itemId: event.itemId,
      tool: event.tool,
      status: event.status,
      final: event.stage === "completed",
    };
  } else if ("delta" in event) {
    if (previous?.final) return items;
    const command: CommandItem =
      previous?.kind === "command"
        ? previous
        : {
            kind: "command",
            itemId: event.itemId,
            command: "",
            cwd: "",
            status: "inProgress",
            output: "",
            exitCode: null,
            final: false,
          };
    next = { ...command, output: command.output + event.delta };
  } else {
    if (previous?.final && event.type === "commandStarted") return items;
    next = {
      kind: "command",
      itemId: event.itemId,
      command: event.command,
      cwd: event.cwd,
      status: event.status,
      exitCode: event.exitCode,
      ...(event.activity ? { activity: event.activity } : {}),
      ...(event.fileSourceLabels ? { fileSourceLabels: event.fileSourceLabels } : {}),
      final: event.type === "commandCompleted",
      ...(event.deferredOutput ? { deferredOutput: event.deferredOutput } : {}),
      output: event.aggregatedOutput ?? (previous?.kind === "command" ? previous.output : ""),
    };
  }
  if (index < 0) return [...items, next];
  const updated = items.slice();
  updated[index] = next;
  return updated;
}
