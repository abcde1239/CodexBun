import desktopPackage from "../../../../package.json" with { type: "json" };
import type {
  DiagnosticsExportOptions,
  DiagnosticsExportResult,
  DiagnosticsStatus,
} from "@shared/diagnostics.ts";
import type { ExecutionObserver } from "../../orchestration/execution/observation.ts";
import { createCapture, type Capture } from "./capture.ts";
import { writeDiagnosticsArchive } from "./exportArchive.ts";

type Destination = string | (() => Promise<string | undefined>);
type ExportJob = { owner: object; cancellation: AbortController; done: Promise<void> };

async function choose(pick: () => Promise<string | undefined>, signal: AbortSignal) {
  let cancel!: () => void;
  const cancelled = new Promise<undefined>((resolve) => {
    cancel = () => resolve(undefined);
  });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    return await Promise.race([pick(), cancelled]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export function createDiagnostics({
  now = () => performance.now(),
  captureSize,
  traceCapacity,
  yieldTurn,
  appVersion = desktopPackage.version,
  engineVersion,
}: {
  now?: () => number;
  captureSize?: number;
  traceCapacity?: number;
  yieldTurn?: () => Promise<unknown>;
  appVersion?: string;
  engineVersion?: string;
} = {}) {
  let generation: { capture?: Capture; observe: ExecutionObserver } | undefined;
  let job: ExportJob | undefined;
  const listeners = new Set<() => void>();
  const status = (): DiagnosticsStatus => ({
    enabled: generation !== undefined,
    exporting: job !== undefined,
  });
  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* Diagnostics must never affect the host. */
      }
    }
  }
  return {
    status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setEnabled(enabled: boolean) {
      if (enabled === (generation !== undefined)) return status();
      if (!enabled) {
        const revoked = generation;
        generation = undefined;
        job?.cancellation.abort();
        revoked?.capture?.clear();
        if (revoked) revoked.capture = undefined;
      } else {
        const next: NonNullable<typeof generation> = {
          capture: createCapture(now, captureSize, traceCapacity),
          observe(event) {
            try {
              next.capture?.record(event);
            } catch {
              next.capture?.drop();
            }
          },
        };
        generation = next;
      }
      notify();
      return status();
    },
    readExecutionObserver: () => generation?.observe,
    cancelExport(owner: object) {
      if (!job || job.owner !== owner || job.cancellation.signal.aborted) return false;
      job.cancellation.abort();
      return true;
    },
    drainExport(owner: object) {
      return job?.owner === owner ? job.done : undefined;
    },
    async export(
      owner: object,
      destination: Destination,
      options?: DiagnosticsExportOptions,
    ): Promise<DiagnosticsExportResult> {
      const source = generation;
      if (!source?.capture) return { status: "disabled" };
      if (job) return { status: "busy" };
      const settled = Promise.withResolvers<void>();
      const current = { owner, cancellation: new AbortController(), done: settled.promise };
      const signal = current.cancellation.signal;
      job = current;
      notify();
      try {
        const path =
          typeof destination === "string" ? destination : await choose(destination, signal);
        if (!path || signal.aborted || !source.capture) return { status: "cancelled" };
        const capture = source.capture;
        const includeDetails = options?.includeDetails === true;
        await writeDiagnosticsArchive(
          path,
          capture,
          capture.snapshot(),
          {
            includeDetails,
            appVersion: /^[\d]+(?:\.[\d]+){1,3}$/.test(appVersion) ? appVersion : "unknown",
            engineVersion:
              engineVersion && /^\d+(?:\.\d+){1,3}$/.test(engineVersion)
                ? engineVersion
                : undefined,
          },
          signal,
          yieldTurn,
        );
        return { status: "exported" };
      } catch {
        return { status: signal.aborted ? "cancelled" : "failed" };
      } finally {
        if (job === current) job = undefined;
        settled.resolve();
        notify();
      }
    },
  };
}

/** Process-local and disabled on startup. There is no persistence or automatic export. */
export const diagnostics = createDiagnostics();
