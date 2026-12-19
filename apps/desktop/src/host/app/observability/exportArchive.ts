import { randomUUID } from "node:crypto";
import { linkSync } from "node:fs";
import { lstat, open, realpath, rm } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { Zip, ZipPassThrough } from "fflate";
import { connectedKinds, ruleVersion, type Capture } from "./capture.ts";

const batchSize = 64;
const zipDate = new Date("2000-01-01T12:00:00Z");

export async function writeDiagnosticsArchive(
  destination: string,
  capture: Capture,
  snapshot: ReturnType<Capture["snapshot"]>,
  settings: { includeDetails: boolean; appVersion: string; engineVersion?: string },
  signal: AbortSignal,
  yieldTurn: () => Promise<unknown> = setImmediate,
) {
  if (
    !isAbsolute(destination) ||
    /^[\\/]{2}/.test(destination) ||
    extname(destination).toLowerCase() !== ".zip" ||
    basename(destination).includes(":")
  )
    throw new Error("Invalid diagnostic destination");
  const parent = await realpath(dirname(destination));
  if (/^[\\/]{2}/.test(parent) || !(await lstat(parent)).isDirectory())
    throw new Error("Invalid diagnostic parent");
  const target = join(parent, basename(destination));
  const temporary = join(parent, `.codexbun-diagnostics-${randomUUID()}.tmp`);
  signal.throwIfAborted();
  const file = await open(temporary, "wx", 0o600);
  let closed = false;
  try {
    const zip = new Zip();
    const encoder = new TextEncoder();
    let chunks: Uint8Array[] = [];
    zip.ondata = (error, data) => {
      if (error) throw error;
      if (data?.length) chunks.push(data);
    };
    async function flush() {
      signal.throwIfAborted();
      if (chunks.length) await file.writeFile(Buffer.concat(chunks));
      chunks = [];
      await yieldTurn();
      signal.throwIfAborted();
    }
    function entry(name: string) {
      const stream = new ZipPassThrough(name);
      stream.mtime = zipDate;
      zip.add(stream);
      return stream;
    }
    const metrics = entry("metrics.jsonl");
    metrics.push(
      encoder.encode(snapshot.metrics.map((row) => JSON.stringify(row)).join("\n") + "\n"),
      true,
    );
    await flush();
    let missingDuringExport = 0;
    if (settings.includeDetails) {
      const spans = entry("spans.jsonl");
      const anonymous = new Map<string, string>();
      function remap(type: "trace" | "attempt" | "item" | "queue", id: number | undefined) {
        if (id === undefined) return;
        const key = `${type}:${id}`;
        const existing = anonymous.get(key);
        if (existing) return existing;
        const code = randomUUID();
        anonymous.set(key, code);
        return code;
      }
      for (let seq = snapshot.lower; seq <= snapshot.upper;) {
        const end = Math.min(seq + batchSize, snapshot.upper + 1);
        let lines = "";
        for (; seq < end; seq++) {
          const span = capture.read(seq);
          if (!span) {
            missingDuringExport++;
            lines += JSON.stringify({ sequence: seq, missing: true }) + "\n";
            continue;
          }
          lines +=
            JSON.stringify({
              ...span,
              trace: remap("trace", span.trace),
              parent: remap("trace", span.parent),
              item: remap("item", span.item),
              attempt: remap("attempt", span.attempt),
              queue: remap("queue", span.queue),
            }) + "\n";
        }
        spans.push(encoder.encode(lines));
        await flush();
      }
      spans.push(new Uint8Array(), true);
    }
    const manifest = entry("manifest.json");
    manifest.push(
      encoder.encode(
        JSON.stringify({
          applicationVersion: settings.appVersion,
          engineVersion: settings.engineVersion ?? null,
          ruleVersion,
          capabilities: {
            executionKinds: connectedKinds,
            nativeToolInternals: false,
            toolAttemptRoles: false,
            toolRegistrationOutcomes: false,
            dynamicToolFailureExecutionEvidence: false,
            toolAttemptEvidence: "matched-item-and-known-result",
            contextPreparation: false,
            mobileTraceCorrelation: "fresh-owned-submission-only",
            mobileOwnedReceiptReconciliation: true,
            mobileDisplayReceipt: false,
            mobileTransportEvidence: "host-response-only",
            engineVersionAvailable: settings.engineVersion !== undefined,
            modelWaitAttribution: false,
          },
          aggregateWindow: {
            firstSequence: snapshot.upper ? 1 : null,
            lastSequence: snapshot.upper,
            fromOffsetMs: 0,
            toOffsetMs: snapshot.elapsedMs,
          },
          detailWindow: settings.includeDetails
            ? {
                firstSequence: snapshot.upper ? snapshot.lower : null,
                lastSequence: snapshot.upper,
                overwrittenBeforeSnapshot: snapshot.overwritten,
                missingDuringExport,
                completeForAggregateWindow:
                  snapshot.overwritten === 0 &&
                  missingDuringExport === 0 &&
                  snapshot.dropped === 0 &&
                  snapshot.correlationLoss === 0 &&
                  snapshot.unlinked === 0 &&
                  snapshot.traceEvictions === 0 &&
                  snapshot.incomplete === 0 &&
                  snapshot.openWaits === 0 &&
                  snapshot.openStages === 0 &&
                  snapshot.openTurns === 0 &&
                  snapshot.pendingQueue === 0,
              }
            : null,
          loss: {
            dropped: snapshot.dropped,
            unlinked: snapshot.unlinked,
            incomplete: snapshot.incomplete,
            correlation: snapshot.correlationLoss,
            traceEvictions: snapshot.traceEvictions,
            openUserWaits: snapshot.openWaits,
            openStages: snapshot.openStages,
            openTurns: snapshot.openTurns,
            pendingQueue: snapshot.pendingQueue,
          },
        }),
      ),
      true,
    );
    zip.end();
    await flush();
    await file.sync();
    await file.close();
    closed = true;
    signal.throwIfAborted();
    // Only the publication metadata operation is synchronous: there is no cancellation gap
    // between the generation check and the atomic, no-overwrite publication of the closed file.
    linkSync(temporary, target);
  } finally {
    if (!closed) await file.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}
