import { createHash } from "node:crypto";
import { join } from "node:path";
import type { InboundActivity } from "../../../shared/conversation/externalAgents.ts";
import { readBoundedUtf8, replaceUtf8Atomically } from "../../platform/storage/snapshotFile.ts";

const maxRows = 64;
const maxBytes = 16 * 1024;
const maxDateTimestamp = 8_640_000_000_000_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function isLive(state: InboundActivity["state"]) {
  return state === "approval" || state === "working" || state === "canceling";
}

function lifecycleRank(state: InboundActivity["state"]): number {
  return isLive(state) ? 0 : state === "interrupted" ? 1 : 2;
}

function isTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= maxDateTimestamp
  );
}

function projectRow(value: unknown): InboundActivity | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { id, state, startedAt, finishedAt } = value as Record<string, unknown>;
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    !uuid.test(id) ||
    !isTimestamp(startedAt) ||
    (finishedAt !== undefined && (!isTimestamp(finishedAt) || finishedAt < startedAt))
  )
    return;
  switch (state) {
    case "approval":
    case "working":
    case "canceling":
    case "completed":
    case "canceled":
    case "rejected":
    case "failed":
    case "timeout":
    case "interrupted":
      return {
        id: id.toLowerCase(),
        state,
        startedAt,
        ...(finishedAt !== undefined && { finishedAt }),
      };
  }
}

function mergeRows(stored: readonly unknown[], incoming: readonly unknown[] = []) {
  const byId = new Map<string, InboundActivity>();
  // Prefer the incoming snapshot and its order when timestamps are equal.
  for (const entries of [incoming, stored]) {
    for (const entry of entries) {
      const row = projectRow(entry);
      if (!row) continue;
      const previous = byId.get(row.id);
      if (previous) {
        // Neither a stale live state nor a recovery marker can undo a terminal result.
        const rank = lifecycleRank(row.state) - lifecycleRank(previous.state);
        if (
          rank < 0 ||
          (rank === 0 &&
            (previous.finishedAt ?? previous.startedAt) >= (row.finishedAt ?? row.startedAt))
        )
          continue;
      }
      byId.set(row.id, row);
    }
  }
  return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, maxRows);
}

function readFile(file: string): string | undefined {
  try {
    return readBoundedUtf8(file, maxBytes);
  } catch {
    // History is optional; do not report storage paths or untrusted contents.
  }
}

function parseRows(data: string | undefined): unknown[] {
  try {
    const parsed: unknown = data === undefined ? undefined : JSON.parse(data);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Display-only history. The caller supplies the selected project's canonical path. */
export function inboundHistory(directory: string) {
  function fileFor(path: string) {
    const scope = createHash("sha256").update(path).digest("hex");
    return join(directory, `inbound-history.v1-${scope}.json`);
  }

  function read(path: string): InboundActivity[] {
    return mergeRows(parseRows(readFile(fileFor(path)))).map((row) =>
      isLive(row.state) ? { ...row, state: "interrupted" } : row,
    );
  }

  function save(path: string, rows: InboundActivity[]): void {
    const file = fileFor(path);
    const previous = readFile(file);
    const merged = mergeRows(parseRows(previous), rows);
    if (!merged.length) return;
    const data = JSON.stringify(merged);
    if (data === previous || Buffer.byteLength(data) > maxBytes) return;

    try {
      replaceUtf8Atomically(file, data, { createParent: true });
    } catch {
      // A failed write must not modify the previous snapshot or stop live tasks.
    }
  }

  return { read, save };
}
