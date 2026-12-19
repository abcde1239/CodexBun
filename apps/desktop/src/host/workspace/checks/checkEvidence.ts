import { createHash } from "node:crypto";
import {
  checkLimits,
  isCheckCounts,
  type CheckCounts,
  type CheckOutcome,
} from "@codexbun/mobile-protocol/checks";
import { commandStatus } from "@codexbun/presentation";
import {
  checkScopeContainsChange,
  type CheckRef,
  type ProjectCheckEvidence,
} from "@codexbun/presentation/checks";
import type {
  CommandExecutionEvent,
  ConversationEvent,
  FileChangeEvent,
  RestoredTurn,
} from "@shared/conversation/conversation.ts";
import { readCommandTiming } from "../../codex/events/commandExecution.ts";
import {
  checkPath,
  checkRecord,
  createProjectCheckDefinitions,
  matchProjectCheck,
  workspaceCheckPath,
  type CheckDefinition,
} from "./projectDefinitions.ts";
import { maxCheckReportOutput, readTapCounts } from "./tapReport.ts";

type Command = Extract<CommandExecutionEvent, { type: "commandStarted" | "commandCompleted" }>;
type Timing = NonNullable<ReturnType<typeof readCommandTiming>>;
type CommandFact = Command & Timing;

const maxHistoryChecks = 512;
const maxRoutes = 64;
const maxRunsPerRoute = 64;
const maxPatchesPerTurn = 128;
const maxPageCursors = 64;
const maxPagePaths = 128;
const historyCursor = /^[a-f0-9]{64}$/;
const maxTimedReportOutput = 4096;

function result({ status, exitCode, aggregatedOutput }: CommandFact): CheckOutcome {
  if (
    commandStatus({ status, exitCode, output: aggregatedOutput ?? "", final: true }, false) ===
    "notStarted"
  )
    return "notRun";
  if (status === "declined") return "declined";
  if (status === "failed") return "failed";
  if (status === "completed" && Number.isInteger(exitCode))
    return exitCode === 0 ? "passed" : "failed";
  return "unknown";
}

function reportableExit(outcome: CheckOutcome, exitCode: number | null) {
  return (
    outcome === "passed" ||
    (outcome === "failed" && exitCode !== null && Number.isInteger(exitCode) && exitCode > 0)
  );
}

// This is an explicitly opted-in reporter protocol, not a test-log parser. Accept
// only the entire final output of this started invocation. Never read report files,
// join across commands or accept a matching fragment of ordinary console output.
function readTimedReport(
  definition: CheckDefinition,
  fact: CommandFact,
  outcome: CheckOutcome,
): CheckCounts | undefined {
  const { aggregatedOutput: stdout, startedAtMs } = fact;
  if (
    definition.report !== "stdout-v1" ||
    !definition.scope ||
    !stdout ||
    startedAtMs === undefined ||
    fact.completedAtMs === undefined ||
    stdout.length > maxTimedReportOutput ||
    !reportableExit(outcome, fact.exitCode)
  )
    return;
  try {
    const report = checkRecord(JSON.parse(stdout));
    const scope = report?.scope;
    if (
      report?.schema !== "codexbun-check/v1" ||
      report.check !== definition.id ||
      typeof report.finishedAtMs !== "number" ||
      !Number.isSafeInteger(report.finishedAtMs) ||
      report.finishedAtMs < startedAtMs ||
      report.finishedAtMs > fact.completedAtMs ||
      !Array.isArray(scope) ||
      scope.length !== definition.scope.length ||
      !definition.scope.every((path, index) => path === scope[index]) ||
      !isCheckCounts(report.counts)
    )
      return;
    return report.counts;
  } catch {
    return;
  }
}

function evidenceFor(
  fact: CommandFact,
  definition: CheckDefinition,
  outcome: CheckOutcome,
  counts?: CheckCounts,
): ProjectCheckEvidence {
  return {
    id: definition.id,
    label: definition.label,
    threadId: fact.threadId,
    turnId: fact.turnId,
    itemId: fact.itemId,
    outcome,
    freshness: "unknown",
    ...(definition.scope ? { scope: definition.scope } : {}),
    ...(counts ? { counts } : {}),
  };
}

function terminalEvidence(
  fact: CommandFact,
  definition: CheckDefinition,
  report: CheckCounts | undefined,
) {
  const outcome = result(fact);
  // A valid report must affirm at least one pass. Without a valid report,
  // only TAP requires more than a successful command exit.
  if (
    outcome === "passed" &&
    (report ? report.failed > 0 || report.passed === 0 : definition.report === "tap")
  )
    return evidenceFor(fact, definition, "unknown");
  return evidenceFor(fact, definition, outcome, report);
}

function withTiming(event: Command): CommandFact {
  return { ...event, ...readCommandTiming(event) };
}

function itemKey({ turnId, itemId }: CheckRef) {
  return JSON.stringify([turnId, itemId]);
}

function validRef(part: string) {
  return !!part && part.length <= 256;
}

function confirmedPatch(event: FileChangeEvent) {
  return (
    event.stage === "completed" &&
    event.status === "completed" &&
    !!event.changes.length &&
    event.changes.length <= 1024
  );
}

// A cursor carries only exact project-relative paths and the patch's turn ID.
// Use the same lexical scope coordinates as live invalidation; do not resolve files.
function recordPageChanges(files: Map<string, string>, event: FileChangeEvent, root: string) {
  const windows = /^[a-z]:[\\/]/i.test(root);
  const slashes = (path: string) => (windows ? path.replaceAll("\\", "/") : path);
  const prefix = slashes(root).replace(/\/$/, "") + "/";
  for (const change of event.changes) {
    const { operation, diff, path } = change;
    const movePath = operation === "update" ? change.movePath : null;
    if (operation === "update" && !diff && !movePath) continue;
    for (const raw of [path, movePath]) {
      if (files.size >= maxPagePaths) return;
      if (!raw || raw.length > prefix.length + checkLimits.path) continue;
      const absolute = slashes(raw);
      if (!absolute.startsWith(prefix)) continue;
      const file = absolute.slice(prefix.length);
      // Prefer the newer page's fact when both mention the same path.
      if (checkPath(file) && !files.has(file)) files.set(file, event.turnId);
    }
  }
}

type Retained = Timing &
  Pick<Command, "command" | "cwd" | "status" | "exitCode"> & {
    evidence: ProjectCheckEvidence;
    // A verified report, even a contradictory one, must still belong to this row.
    reportDigest?: string;
  };
type Route = {
  owner?: { released: boolean };
  runs: Map<string, Retained | null>;
  ambiguous?: true;
};

function reportDigest(output: string | null) {
  if (output && output.length <= maxCheckReportOutput) {
    // Hash UTF-16 code units (no replacement of malformed surrogate pairs).
    return createHash("sha256").update(output, "utf16le").digest("hex");
  }
}

function matches(fact: CommandFact, saved: Retained) {
  return (
    fact.command === saved.command &&
    fact.cwd === saved.cwd &&
    fact.status === saved.status &&
    fact.exitCode === saved.exitCode &&
    fact.startedAtMs === saved.startedAtMs &&
    fact.completedAtMs === saved.completedAtMs &&
    (saved.reportDigest === undefined ||
      reportDigest(fact.aggregatedOutput) === saved.reportDigest) &&
    (saved.evidence.outcome !== "notRun" || result(fact) === "notRun")
  );
}

// One instance belongs to the window's workspace router, shared by its lanes and
// its already-authorized desktop/phone history reads. Never register it globally.
export function createProjectChecks() {
  const prepare = createProjectCheckDefinitions();
  const routes = new Map<string, Route>();
  const pageChanges = new Map<string, Map<string, string>>();
  const pageKey = (route: string, cursor: string) => `${route}:${cursor}`;
  const routeKey = (workspace: string, threadId: string) => JSON.stringify([workspace, threadId]);

  function rememberRoute(key: string, route: Route) {
    routes.delete(key);
    if (routes.size >= maxRoutes) routes.delete(routes.keys().next().value!);
    routes.set(key, route);
    return route;
  }

  function rememberRun(
    route: Route,
    fact: CommandFact,
    evidence: ProjectCheckEvidence,
    report?: CheckCounts,
  ) {
    if (route.runs.size >= maxRunsPerRoute) route.runs.delete(route.runs.keys().next().value!);
    const { command, cwd, status, exitCode, startedAtMs, completedAtMs } = fact;
    route.runs.set(itemKey(fact), {
      command,
      cwd,
      status,
      exitCode,
      startedAtMs,
      completedAtMs,
      evidence,
      ...(report && { reportDigest: reportDigest(fact.aggregatedOutput) }),
    });
  }

  function openLive(workspace: string, resumeThreadId: string | undefined, owner: AbortSignal) {
    const root = workspaceCheckPath(workspace);
    const lease = { released: owner.aborted };
    const close = () => {
      lease.released = true;
      owner.removeEventListener("abort", close);
    };
    if (!owner.aborted) owner.addEventListener("abort", close, { once: true });
    let route: Route | undefined;
    let boundThread: string | undefined;
    let turnId: string | undefined;
    let project: ReturnType<typeof prepare>;
    const patches = new Set<string>();
    const starts = new Map<
      string,
      { command: string; cwd: string; startedAtMs?: number; receivedAt: number }
    >();

    function observe(event: ConversationEvent): ConversationEvent {
      if (!root || lease.released || !("threadId" in event) || !validRef(event.threadId))
        return event;
      if (event.type === "turn") {
        if (!validRef(event.turnId) || event.turnId === turnId) return event;
        if (event.threadId !== (boundThread ?? resumeThreadId ?? event.threadId)) return event;
        if (!boundThread) {
          boundThread = event.threadId;
          const key = routeKey(root, boundThread);
          const prior = routes.get(key);
          if (
            !prior ||
            (resumeThreadId === boundThread &&
              (!prior.owner || prior.owner.released) &&
              !prior.ambiguous)
          ) {
            route = rememberRoute(key, { owner: lease, runs: prior?.runs ?? new Map() });
          } else {
            // A different writer with a colliding route cannot read or update the
            // previous writer's runs. Do not lend either writer's data to history.
            prior.ambiguous = true;
            prior.runs.clear();
            for (const cursorKey of pageChanges.keys())
              if (cursorKey.startsWith(`${key}:`)) pageChanges.delete(cursorKey);
          }
        }
        turnId = event.turnId;
        patches.clear();
        starts.clear();
        project = prepare(root);
        return event;
      }
      if (event.threadId !== boundThread || !("turnId" in event) || event.turnId !== turnId)
        return event;
      const current =
        route && !route.ambiguous && routes.get(routeKey(root, boundThread)) === route
          ? route
          : undefined;
      if (event.type === "fileChange" && current && confirmedPatch(event)) {
        if (patches.has(event.itemId) || patches.size >= maxPatchesPerTurn) return event;
        patches.add(event.itemId);
        const refs: CheckRef[] = [];
        let comparisons = 16_384;
        for (const saved of current.runs.values()) {
          const check = saved?.evidence;
          if (!saved || !check?.scope || check.freshness !== "unknown") continue;
          comparisons -= event.changes.length;
          if (comparisons < 0) break;
          if (!event.changes.some((change) => checkScopeContainsChange(check, change))) continue;
          saved.evidence = { ...check, freshness: "changedAfter" };
          const { threadId, turnId, itemId } = check;
          refs.push({ threadId, turnId, itemId });
        }
        return refs.length ? { ...event, checksChanged: refs } : event;
      }
      if (event.type !== "commandStarted" && event.type !== "commandCompleted") return event;
      if (!validRef(event.itemId)) return event;
      const match = matchProjectCheck(project, event.cwd, event.command);
      if (!match) return event;
      const fact = withTiming(event);
      if (event.type === "commandStarted") {
        if (event.status !== "inProgress") return event;
        if (!starts.has(event.itemId) && starts.size < maxRunsPerRoute)
          starts.set(event.itemId, {
            command: event.command,
            cwd: event.cwd,
            startedAtMs: fact.startedAtMs,
            receivedAt: Date.now(),
          });
        return { ...event, check: evidenceFor(fact, match.check, "unknown") };
      }
      if (fact.status === "inProgress") return event;
      const key = itemKey(event);
      const saved = current?.runs.get(key);
      if (saved === null) return event;
      if (saved) {
        if (matches(fact, saved)) return { ...event, check: saved.evidence };
        current?.runs.set(key, null);
        return event;
      }
      const start = starts.get(event.itemId);
      starts.delete(event.itemId);
      // Some engine versions do not timestamp command items. On live delivery
      // only, fill missing endpoints from the exact matching invocation. Never
      // replace an engine timestamp with a wider receipt window or synthesize
      // receipt times in an independently loaded history row.
      const matchedStart = start?.command === event.command && start.cwd === event.cwd;
      const reportFact =
        (fact.startedAtMs === undefined || fact.completedAtMs === undefined) && matchedStart
          ? {
              ...fact,
              startedAtMs: fact.startedAtMs ?? start.startedAtMs ?? start.receivedAt,
              completedAtMs: fact.completedAtMs ?? Date.now(),
            }
          : fact;
      const outcome = result(fact);
      let report: CheckCounts | undefined;
      if (match.check.report === "tap") {
        if (matchedStart && fact.aggregatedOutput && reportableExit(outcome, fact.exitCode))
          report = readTapCounts(fact.aggregatedOutput);
      } else if (match.check.report === "stdout-v1") {
        report = readTimedReport(match.check, reportFact, outcome);
      }
      const evidence = {
        ...terminalEvidence(fact, match.check, report),
        ...(match.check.scope && { workspaceRoot: match.root }),
      };
      if (current) rememberRun(current, fact, evidence, report);
      return { ...event, check: evidence };
    }
    return { observe, close };
  }

  function history(
    workspace: string,
    threadId: string,
    turns: RestoredTurn[],
    verifiedPage?: { before?: string },
  ) {
    const root = workspaceCheckPath(workspace);
    if (!root || !validRef(threadId)) return turns;
    const routeId = routeKey(root, threadId);
    let route = routes.get(routeId);
    const { before } = verifiedPage ?? {};
    const first = turns[0];
    const next = first?.historyBefore;
    const paged = verifiedPage && !route?.ambiguous;
    const newer =
      paged && before && historyCursor.test(before)
        ? pageChanges.get(pageKey(routeId, before))
        : undefined;
    const toCarry =
      paged &&
      first?.threadId === threadId &&
      validRef(first.turnId) &&
      next &&
      next !== before &&
      historyCursor.test(next)
        ? new Map(newer)
        : undefined;
    let pageWork = 16_384;
    let remainingCold = maxRunsPerRoute;
    let coldProject: { definitions: ReturnType<typeof prepare> } | undefined;
    const projectCommand = (
      event: Command,
    ): { check: ProjectCheckEvidence; retained?: Retained } | undefined => {
      const fact = withTiming(event);
      const saved = route?.runs.get(itemKey(fact));
      if (saved !== undefined) {
        if (!saved || !matches(fact, saved)) return;
        const { workspaceRoot: _, ...check } = saved.evidence;
        return { check, retained: saved };
      }
      // TAP and plain exit codes have no self-identifying history evidence.
      // Only a timed, self-identifying report can establish a cold result. Use
      // the stored command's cwd, not the containing thread's workspace as cwd.
      // Ordinary reads never load configuration from disk.
      if (
        fact.startedAtMs === undefined ||
        fact.completedAtMs === undefined ||
        !fact.aggregatedOutput ||
        fact.aggregatedOutput.length > maxTimedReportOutput ||
        !fact.aggregatedOutput.includes('"codexbun-check/v1"')
      )
        return;
      coldProject ??= { definitions: prepare(root) };
      const match = matchProjectCheck(coldProject.definitions, fact.cwd, fact.command);
      if (!match) return;
      const report = readTimedReport(match.check, fact, result(fact));
      if (!report) return;
      const check = terminalEvidence(fact, match.check, report);
      // Only a matched, timed report can seed a route that has no live owner.
      // A colliding writer can neither adopt these runs as a new thread nor share them.
      if (route?.ambiguous || remainingCold <= 0) return { check };
      remainingCold--;
      route ??= rememberRoute(routeId, { runs: new Map() });
      rememberRun(
        route,
        fact,
        { ...check, ...(check.scope && { workspaceRoot: match.root }) },
        report,
      );
      return { check, retained: route.runs.get(itemKey(fact)) ?? undefined };
    };

    // Only fresh projections from this read can become candidates. The event
    // objects we update below are ours, not caller-owned pre-annotated history.
    type Candidate = { event: Command & { check: ProjectCheckEvidence }; retained?: Retained };
    const candidates = new Set<Candidate>();
    let comparisons = 16_384;
    let projected: RestoredTurn[] | undefined;
    for (const [turnIndex, turn] of turns.entries()) {
      if (turn.threadId !== threadId || !validRef(turn.turnId)) continue;
      let events: RestoredTurn["events"] | undefined;
      const added: Candidate[] = [];
      for (const [eventIndex, event] of turn.events.entries()) {
        if (
          !("itemId" in event) ||
          typeof event.itemId !== "string" ||
          !validRef(event.itemId) ||
          event.threadId !== threadId ||
          event.turnId !== turn.turnId
        )
          continue;
        if (event.type === "commandCompleted" && event.status !== "inProgress" && !event.check) {
          const result = projectCommand(event);
          if (!result) continue;
          const row = { ...event, check: result.check };
          (events ??= turn.events.slice())[eventIndex] = row;
          if (
            row.check.scope &&
            row.check.freshness === "unknown" &&
            (row.check.outcome === "passed" || row.check.outcome === "failed")
          ) {
            if (
              row.check.scope.some((file) => {
                const changedIn = newer?.get(file);
                return changedIn !== undefined && changedIn !== turn.turnId;
              })
            ) {
              // This ordering is proven only for this cursor chain. Do not
              // write it into the route-wide retained invocation evidence.
              row.check = { ...row.check, freshness: "changedAfter" };
            } else added.push({ event: row, retained: result.retained });
          }
        } else if (event.type === "fileChange" && confirmedPatch(event)) {
          if (toCarry && toCarry.size < maxPagePaths && pageWork >= event.changes.length) {
            pageWork -= event.changes.length;
            recordPageChanges(toCarry, event, root);
          }
          if (comparisons <= 0) continue;
          const affected: CheckRef[] = [];
          for (const candidate of candidates) {
            const check = candidate.event.check;
            if (check.turnId === turn.turnId) continue;
            comparisons -= event.changes.length;
            if (comparisons < 0) break;
            const scoped = { ...check, workspaceRoot: root };
            if (!event.changes.some((change) => checkScopeContainsChange(scoped, change))) continue;
            candidate.event.check = { ...check, freshness: "changedAfter" };
            candidates.delete(candidate);
            affected.push({ threadId, turnId: check.turnId, itemId: check.itemId });
            const { retained } = candidate;
            if (retained && route?.runs.get(itemKey(check)) === retained)
              retained.evidence = { ...retained.evidence, freshness: "changedAfter" };
          }
          if (affected.length)
            (events ??= turn.events.slice())[eventIndex] = { ...event, checksChanged: affected };
        }
      }
      if (events) (projected ??= turns.slice())[turnIndex] = { ...turn, events };
      // A historical patch cannot establish ordering within its own turn.
      for (const candidate of added) {
        if (candidates.size >= maxHistoryChecks)
          candidates.delete(candidates.values().next().value!);
        candidates.add(candidate);
      }
    }
    if (toCarry && next) {
      const key = pageKey(routeId, next);
      // Replace the snapshot, including when this read proves no scope changes.
      pageChanges.delete(key);
      if (toCarry.size) {
        if (pageChanges.size >= maxPageCursors)
          pageChanges.delete(pageChanges.keys().next().value!);
        pageChanges.set(key, toCarry);
      }
    }
    return projected ?? turns;
  }

  return { openLive, history };
}

export type ProjectChecks = ReturnType<typeof createProjectChecks>;
