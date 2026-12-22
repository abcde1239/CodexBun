import type { NativeMemorySnapshot } from "@shared/settings/effectivePolicy.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { openAppServer } from "../client/appServer.ts";
import { matchesWorkspace } from "../threads/projectThreads/discovery.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
}

const maxSummaryCharacters = 64_000;

function boundedSummary(value: unknown): Pick<NativeMemorySnapshot, "summary" | "truncated"> {
  if (typeof value !== "string" || !value.trim()) return { summary: null };
  if (value.length <= maxSummaryCharacters) return { summary: value };
  return { summary: value.slice(0, maxSummaryCharacters), truncated: true };
}

async function bounded<T>(
  request: Request,
  owner: AbortSignal | undefined,
  read: (rpc: Request) => Promise<T>,
): Promise<T> {
  const lifetime = new AbortController();
  const signal = owner ? AbortSignal.any([owner, lifetime.signal]) : lifetime.signal;
  const rpc: Request = async (method, params) => {
    signal.throwIfAborted();
    return request(method, params, signal);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Memory preflight timed out")), 5000);
    });
    return await Promise.race([read(rpc), timeout]);
  } finally {
    clearTimeout(timer);
    lifetime.abort();
  }
}

async function canOfferDefault(request: Request, cwd: string, resumeThreadId?: string) {
  if (resumeThreadId !== undefined) {
    if (!isCodexThreadId(resumeThreadId)) return false;
    const receipt = await request("thread/read", { threadId: resumeThreadId, includeTurns: false });
    const thread = record(receipt?.thread);
    if (
      thread?.id !== resumeThreadId ||
      thread.ephemeral !== false ||
      thread.archived === true ||
      thread.parentThreadId !== null ||
      thread.attachedToThreadId != null ||
      (thread.source !== "appServer" && thread.source !== "cli" && thread.source !== "vscode") ||
      (thread.threadSource != null && thread.threadSource !== "user") ||
      !(await matchesWorkspace(thread.cwd, cwd))
    )
      return false;
  }
  const [response, policy] = await Promise.all([
    request("config/read", { cwd }),
    request("configRequirements/read", {}),
  ]);
  const config = record(response?.config);
  const features = record(config?.features);
  const origins = record(response?.origins);
  const memories = record(config?.memories);
  const requirements = record(policy?.requirements);
  const requiredFeatures = record(requirements?.featureRequirements);
  // `features.memories: false` alone is also the engine's synthesized default.
  // Origins distinguish that default from an explicit canonical setting; the
  // legacy alias is not protected by the canonical runtime key in 0.172.0.
  return (
    features?.memories === false &&
    !!origins &&
    !Object.hasOwn(origins, "features.memories") &&
    !Object.hasOwn(origins, "features.memory_tool") &&
    !Object.hasOwn(features, "memory_tool") &&
    (config?.memories == null ||
      (!!memories &&
        (memories.use_memories == null || memories.use_memories === true) &&
        (memories.generate_memories == null || memories.generate_memories === true))) &&
    (policy?.requirements === null ||
      (!!requirements &&
        (requirements.featureRequirements === null ||
          (!!requiredFeatures &&
            !Object.hasOwn(requiredFeatures, "memories") &&
            !Object.hasOwn(requiredFeatures, "memory_tool")))))
  );
}

// The local preference or launch environment opts in. This never edits TOML or a thread's
// durable memory mode. The engine retains authority over memory eligibility,
// its native data store, and automatic compaction.
export async function optInToNativeMemory(
  request: Request,
  cwd: string,
  resumeThreadId?: string,
  signal?: AbortSignal,
  offer = false,
) {
  if (!offer && process.env.CODEXBUN_NATIVE_MEMORY !== "1") return;
  signal?.throwIfAborted();
  const eligible = await bounded(request, signal, (rpc) =>
    canOfferDefault(rpc, cwd, resumeThreadId),
  ).catch(() => false);
  signal?.throwIfAborted();
  if (!eligible) return;

  // This is a default for this owned app-server process, not config/value/write.
  // If the mutation's outcome is ambiguous, the caller closes the process
  // rather than sending a turn on a connection with unknown enablement.
  const response = await bounded(request, signal, (rpc) =>
    rpc("experimentalFeature/enablement/set", { enablement: { memories: true } }),
  ).catch(() => undefined);
  signal?.throwIfAborted();
  if (record(response?.enablement)?.memories !== true)
    throw new Error("无法确认此 Codex 进程的 Memory 设置，未发送消息。");
}

/**
 * Reads the native memory projection from an already started conversation.
 *
 * This deliberately does not start/resume a thread, change enablement, read the
 * on-disk store, or expose raw RPC errors. Older engines may not implement one
 * of these experimental methods, so each read is independent and best effort.
 */
export async function readNativeMemory(
  request: Request,
  threadId: string,
  signal?: AbortSignal,
): Promise<NativeMemorySnapshot> {
  signal?.throwIfAborted();
  const [status, memory] = await Promise.allSettled([
    bounded(request, signal, (rpc) => rpc("memory/status", {})),
    bounded(request, signal, (rpc) => rpc("thread/memory/read", { threadId })),
  ]);
  signal?.throwIfAborted();

  const statusRecord = status.status === "fulfilled" ? record(status.value) : undefined;
  const summaryRecord = memory.status === "fulfilled" ? record(memory.value) : undefined;
  const summary = boundedSummary(summaryRecord?.summary);
  const hasReadableResult =
    !!summaryRecord && (summaryRecord.summary == null || typeof summaryRecord.summary === "string");
  const consolidatedThreads = statusRecord?.v2ConsolidatedThreads;

  return {
    state: hasReadableResult ? "available" : "unavailable",
    ...(typeof statusRecord?.v2Ready === "boolean" && { ready: statusRecord.v2Ready }),
    ...(typeof consolidatedThreads === "number" &&
      Number.isSafeInteger(consolidatedThreads) &&
      consolidatedThreads >= 0 && { consolidatedThreads }),
    summary: summary.summary,
    ...(summary.truncated && { truncated: true }),
  };
}
