import { checkScopeContainsChange } from "@codexbun/presentation/checks";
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
  check?: Extract<CommandExecutionEvent, { type: "commandStarted" | "commandCompleted" }>["check"];
  fileSourceLabels?: readonly string[];
  final: boolean;
};
export type FileChangeItem = Pick<
  FileChangeEvent,
  "itemId" | "changes" | "status" | "checksChanged"
> & {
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

// Only compares an already observed successful write with settled checks in
// this reducer (one turn). No path I/O or cross-client state is involved.
export function checkedFilesChanged(items: readonly ChatItem[], event: FileChangeEvent) {
  if (
    event.checksChanged ||
    event.stage !== "completed" ||
    event.status !== "completed" ||
    !event.changes.length ||
    items.some((item) => item.kind === "fileChange" && item.itemId === event.itemId && item.final)
  )
    return event.checksChanged;
  return items.flatMap((item) => {
    if (item.kind !== "command" || !item.final || !item.check) return [];
    const check = item.check;
    if (
      check.threadId !== event.threadId ||
      check.turnId !== event.turnId ||
      check.itemId !== item.itemId ||
      !event.changes.some((change) => checkScopeContainsChange(check, change))
    )
      return [];
    return [{ threadId: check.threadId, turnId: check.turnId, itemId: check.itemId }];
  });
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

type ItemFamily = ChatItem["kind"] | "plan";

function itemFamily(event: ItemEvent): ItemFamily {
  switch (event.type) {
    case "plan":
    case "planDelta":
      return "plan";
    case "message":
    case "delta":
      return "reply";
    case "commandStarted":
    case "commandOutputDelta":
    case "commandCompleted":
      return "command";
    default:
      return event.type;
  }
}

export function reconcileItem(items: ChatItem[], event: ItemEvent): ChatItem[] {
  const family = itemFamily(event);
  const index = items.findIndex(
    (item) =>
      item.itemId === event.itemId &&
      (item.kind === "reply" && item.plan ? "plan" : item.kind) === family,
  );
  const next = nextItem(items[index], event, items);
  if (!next) return items;
  return index < 0 ? [...items, next] : items.with(index, next);
}

// One unpublished turn only. Neither the index nor its mutable owner enters chat state.
export class HistoryItems {
  readonly items: ChatItem[] = [];
  private readonly positions: Partial<Record<ItemFamily, Map<string | undefined, number>>> = {};
  private checks: ChatItem[] | undefined = [];

  observe(event: ItemEvent) {
    const family = itemFamily(event);
    const positions = (this.positions[family] ??= new Map());
    const index = positions.get(event.itemId) ?? this.items.length;
    // A check may complete out of order. Only rebuild in first-appearance order on demand.
    if (event.type === "fileChange" && !event.checksChanged && !this.checks)
      this.checks = this.items.filter(
        (item) => item.kind === "command" && item.final && item.check,
      );
    const next = nextItem(this.items[index], event, this.checks ?? this.items);
    if (!next) return;
    if (next.kind === "command" && next.final && next.check) this.checks = undefined;
    if (index === this.items.length) positions.set(event.itemId, index);
    this.items[index] = next;
  }
}

function nextItem(
  existing: ChatItem | undefined,
  event: ItemEvent,
  checks: readonly ChatItem[],
): ChatItem | undefined {
  if (event.type === "toolDetail") {
    const previous = existing?.kind === "toolDetail" ? existing : undefined;
    if (previous?.final && event.status === "inProgress") return;
    const { type: _type, threadId: _threadId, turnId: _turnId, delta, ...data } = event;
    return {
      ...data,
      kind: "toolDetail",
      text: delta && previous ? (previous.text + data.text).slice(-32768) : data.text,
      final: event.status !== "inProgress",
    };
  }
  if (event.type === "contextCompaction") {
    if (
      existing?.kind === "contextCompaction" &&
      (existing.status === event.status ||
        existing.status === "completed" ||
        event.status === "running")
    )
      return;
    return {
      kind: "contextCompaction",
      itemId: event.itemId,
      status: event.status,
    };
  }
  if (event.type === "generatedArtifact") {
    if (existing) return;
    return { kind: "generatedArtifact", itemId: event.itemId, final: true, artifact: event };
  }
  const previous =
    existing?.kind === "generatedArtifact" || existing?.kind === "contextCompaction"
      ? undefined
      : existing;
  let next: ChatItem;
  if ("text" in event) {
    const isPlan = event.type === "plan" || event.type === "planDelta";
    const reply = previous?.kind === "reply" ? previous : undefined;
    const final = event.type === "message" || event.type === "plan";
    if (reply?.final && !final) return;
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
    if (previous?.final && event.stage !== "completed") return;
    const checksChanged =
      (previous?.final ? event.checksChanged : checkedFilesChanged(checks, event)) ??
      (previous?.kind === "fileChange" ? previous.checksChanged : undefined);
    next = {
      kind: "fileChange",
      itemId: event.itemId,
      status: event.status,
      changes: event.changes,
      ...(checksChanged?.length ? { checksChanged } : {}),
      final: event.stage === "completed",
    };
  } else if (event.type === "mcpToolCall") {
    if (previous?.final && event.stage === "started") return;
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
      return;
    next = {
      kind: "collabActivity",
      itemId: event.itemId,
      tool: event.tool,
      status: event.status,
      final: event.stage === "completed",
    };
  } else if ("delta" in event) {
    if (previous?.final) return;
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
    if (
      previous?.final &&
      (event.type === "commandStarted" ||
        (previous.kind === "command" && previous.check && !event.check))
    )
      return;
    next = {
      kind: "command",
      itemId: event.itemId,
      command: event.command,
      cwd: event.cwd,
      status: event.status,
      exitCode: event.exitCode,
      ...(event.check ? { check: event.check } : {}),
      ...(event.activity ? { activity: event.activity } : {}),
      ...(event.fileSourceLabels ? { fileSourceLabels: event.fileSourceLabels } : {}),
      final: event.type === "commandCompleted",
      ...(event.deferredOutput ? { deferredOutput: event.deferredOutput } : {}),
      output: event.aggregatedOutput ?? (previous?.kind === "command" ? previous.output : ""),
    };
  }
  return next;
}
