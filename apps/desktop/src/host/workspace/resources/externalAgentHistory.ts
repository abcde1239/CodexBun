import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentRow, PriorExchange } from "../../../shared/conversation/externalAgents.ts";
import { readBoundedUtf8, replaceUtf8Atomically } from "../../platform/storage/snapshotFile.ts";

const maxBytes = 1024 * 1024;
const scopeLimit = 24;
const totalLimit = 256;
const answerLimit = 2048;
const taskLimit = 240;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const delegationId = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("a2a:") && uuid.test(v.slice(4));

type Refresh = { key: string; binding: string };
type Snapshot = {
  scope: string;
  profileId: string;
  delegationId: string;
  previousId?: string;
  state: AgentRow["state"];
  turn: PriorExchange;
  earlier?: PriorExchange[];
  refresh?: Refresh;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function exchange(value: unknown): PriorExchange | undefined {
  const turn = record(value);
  if (
    !turn ||
    !(
      turn.task === undefined ||
      (typeof turn.task === "string" && turn.task.length <= taskLimit)
    ) ||
    !(
      turn.answer === undefined ||
      (typeof turn.answer === "string" && turn.answer.length <= answerLimit)
    ) ||
    typeof turn.partial !== "boolean"
  )
    return;
  return { task: turn.task, answer: turn.answer, partial: turn.partial };
}

function snapshot(value: unknown): Snapshot | undefined {
  const data = record(value);
  if (!data) return;
  const { scope, profileId, delegationId: id, previousId, state } = data;
  const turn = exchange(data.turn);
  if (
    typeof scope !== "string" ||
    !/^[a-f0-9]{64}$/.test(scope) ||
    typeof profileId !== "string" ||
    !uuid.test(profileId) ||
    !delegationId(id) ||
    (previousId !== undefined && (!delegationId(previousId) || previousId === id)) ||
    !turn
  )
    return;
  switch (state) {
    case "running":
    case "completed":
    case "failed":
    case "interrupted":
    case "unknown":
    case "waiting-input":
    case "waiting-auth": {
      const earlier = Array.isArray(data.earlier)
        ? data.earlier
            .slice(-4)
            .map(exchange)
            .filter((item) => item !== undefined)
        : undefined;
      const refresh = record(data.refresh);
      const binding = refresh?.binding;
      const key = refresh?.key;
      return {
        scope,
        profileId,
        delegationId: id,
        previousId,
        state,
        turn,
        earlier,
        ...(typeof key === "string" &&
          uuid.test(key) &&
          typeof binding === "string" &&
          /^[a-f0-9]{64}$/.test(binding) && { refresh: { key, binding } }),
      };
    }
  }
}

function excerpt(text: string | undefined, limit: number) {
  return text?.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

type Observation = Pick<AgentRow, "state" | "result" | "preview">;
function observedAnswer(row: Observation): Pick<PriorExchange, "answer" | "partial"> {
  const answer = row.result?.text ?? row.preview;
  return {
    answer: excerpt(answer, answerLimit),
    partial: !!answer && (!row.result || row.result.truncated || answer.length > answerLimit),
  };
}

function matchesRow(row: Snapshot, scope: string, profileId: string, id: string) {
  return row.scope === scope && row.profileId === profileId && row.delegationId === id;
}

// No connection data, source metadata, approval tickets, or reusable remote handles live here.
export function externalAgentHistory(directory: string) {
  const file = join(directory, "external-history.v1.json");
  function read(): Snapshot[] {
    try {
      const raw = readBoundedUtf8(file, maxBytes);
      const parsed: unknown = raw === undefined ? undefined : JSON.parse(raw);
      if (Array.isArray(parsed))
        return parsed
          .slice(-totalLimit)
          .map(snapshot)
          .filter((item) => item !== undefined);
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
    }
    return [];
  }
  function write(records: Snapshot[]) {
    if (!records.length) return rmSync(file, { force: true });
    // Work newest-first so a byte-bound eviction cannot remove a newer snapshot first.
    let size = 2;
    const encoded: string[] = [];
    for (let i = records.length - 1; i >= Math.max(0, records.length - totalLimit); i--) {
      const item = JSON.stringify(records[i]);
      size += Buffer.byteLength(item) + (encoded.length ? 1 : 0);
      if (size > maxBytes) break;
      encoded.push(item);
    }
    replaceUtf8Atomically(file, `[${encoded.reverse().join(",")}]`);
  }
  return {
    list(scope: string, allowedProfile: (id: string) => boolean) {
      try {
        return read()
          .filter((row) => row.scope === scope && allowedProfile(row.profileId))
          .slice(-scopeLimit);
      } catch {
        return [];
      }
    },
    save(scope: string, profileId: string, row: AgentRow, binding?: string) {
      const records = read();
      const matches = (r: Snapshot) => matchesRow(r, scope, profileId, row.delegationId);
      const previous = records.findLast(matches);
      const entry = snapshot({
        scope,
        profileId,
        delegationId: row.delegationId,
        previousId: row.previousId,
        state: row.state,
        turn: {
          task: excerpt(row.task, taskLimit),
          ...observedAnswer(row),
        },
        ...(previous && { earlier: [...(previous.earlier ?? []).slice(-3), previous.turn] }),
        ...(binding &&
          (row.state === "running" || row.state === "unknown" || row.state === "waiting-auth") && {
            refresh: { key: randomUUID(), binding },
          }),
      });
      if (!entry) return;
      const scoped = records
        .filter((r) => r.scope === scope && !matches(r))
        .slice(-(scopeLimit - 1));
      write([...records.filter((r) => r.scope !== scope || scoped.includes(r)), entry]);
    },
    pending(scope: string, profileId: string, id: string) {
      return read().findLast((row) => matchesRow(row, scope, profileId, id))?.refresh;
    },
    finish(scope: string, profileId: string, id: string, pending: Refresh, row: Observation) {
      const records = read();
      const entry = records.findLast((item) => matchesRow(item, scope, profileId, id));
      if (entry?.refresh?.key !== pending.key || entry.refresh.binding !== pending.binding) return;
      // Authentication ends the current stream, not the remote task.
      if (row.state !== "waiting-auth") entry.refresh = undefined;
      entry.state = row.state;
      const answer = observedAnswer(row);
      // An empty terminal receipt does not erase an already retained partial answer.
      if (answer.answer) Object.assign(entry.turn, answer);
      write(records);
    },
    seal(scope: string, profileId: string, id: string) {
      const records = read();
      const entry = records.findLast((row) => matchesRow(row, scope, profileId, id));
      if (!entry?.refresh) return;
      entry.refresh = undefined;
      write(records);
    },
    remove(remove: (row: Snapshot) => boolean) {
      // Also remove an unusable/empty journal rather than leaving dead retained content behind.
      const records = read();
      const kept = records.filter((row) => !remove(row));
      if (!kept.length || kept.length !== records.length) write(kept);
    },
  };
}
