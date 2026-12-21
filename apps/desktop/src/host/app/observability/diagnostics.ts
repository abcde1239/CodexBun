import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { diagnosticVersion } from "./diagnosticVersion.ts";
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
  let preference: string | undefined;
  const controller = {
    initialize(directory: string) {
      if (preference) return;
      const file = join(directory, "agent-diagnostics.enabled");
      // Restore once per process, never persist captures or export options.
      try {
        if (readFileSync(file, "utf8") === "true") controller.setEnabled(true);
      } catch {
        // Missing or unreadable consent is not an opt-in.
      }
      preference = file;
    },
    status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setEnabled(enabled: boolean) {
      if (enabled && generation) return status();
      if (!enabled) {
        const revoked = generation;
        generation = undefined;
        job?.cancellation.abort();
        revoked?.capture?.clear();
        if (revoked) revoked.capture = undefined;
        try {
          if (preference) rmSync(preference, { force: true });
        } finally {
          notify();
        }
        return status();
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
        if (preference) {
          mkdirSync(dirname(preference), { recursive: true });
          const temporary = `${preference}.${randomUUID()}.tmp`;
          try {
            writeFileSync(temporary, "true", { flag: "wx", mode: 0o600 });
            renameSync(temporary, preference);
          } finally {
            rmSync(temporary, { force: true });
          }
        }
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
            appVersion: diagnosticVersion(appVersion) ?? "unknown",
            engineVersion: diagnosticVersion(engineVersion),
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
  return controller;
}

export const diagnostics = createDiagnostics();
