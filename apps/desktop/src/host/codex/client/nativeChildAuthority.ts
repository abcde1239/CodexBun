/** Host-mediated operations are never inherited by native child threads. */
export function ownsEngineRequest(
  params: { threadId?: unknown; turnId?: unknown } | undefined,
  owner: { threadId: string; turnId?: string },
  canWaitForReceipt: boolean,
): boolean {
  const turn = params?.turnId;
  return (
    typeof owner.threadId === "string" &&
    owner.threadId.length > 0 &&
    params?.threadId === owner.threadId &&
    typeof turn === "string" &&
    turn.length > 0 &&
    turn.length <= 256 &&
    turn === turn.trim() &&
    (owner.turnId === undefined ? canWaitForReceipt : turn === owner.turnId)
  );
}

function ordinarySource(source: unknown) {
  // Fixed v2 SessionSource uses both strings and externally tagged objects.
  // `unknown` is a valid protocol enum (e.g. mapped from internal provenance);
  // it is not evidence of an unknown request owner. `custom` is not a subagent.
  if (
    source === undefined ||
    source === "cli" ||
    source === "vscode" ||
    source === "exec" ||
    source === "appServer" ||
    source === "unknown"
  )
    return true;
  return (
    typeof source === "object" &&
    source !== null &&
    !Array.isArray(source) &&
    Object.keys(source).length === 1 &&
    Object.hasOwn(source, "custom") &&
    typeof (source as { custom: unknown }).custom === "string"
  );
}

/** A child or attached thread cannot be rebound as a root writer. */
export function assertRootWriter(
  thread:
    | {
        parentThreadId?: unknown;
        attachedToThreadId?: unknown;
        source?: unknown;
      }
    | undefined,
) {
  // Older compatible replies may omit source/ancestry. The exact start/resume
  // and policy receipt still binds the writer; individual requests need its turn.
  if (
    !thread ||
    thread.parentThreadId != null ||
    thread.attachedToThreadId != null ||
    !ordinarySource(thread.source)
  ) {
    throw new Error("无法确认独立主会话权限；子代理或附属会话不能作为主会话执行。");
  }
}
