import { createHmac, randomBytes } from "node:crypto";
import { isAbsolute, relative, resolve, sep, win32 } from "node:path";
import type { ChildTask } from "@shared/conversation/childThreadStatus.ts";
import { asRecord } from "../turns/planMode.ts";

const maxTurns = 12;
const maxIdentityTurns = 4096;
const maxItems = 256;
const maxIdentityItems = 4096;
const maxRecords = 64;
const maxChanges = 32;
const maxScannedChanges = 128;
const maxResult = 480;
const pathKey = randomBytes(32);

type EffectOrigin = { threadId: string; turnId: string; itemId: string };
/** Observed file receipt or completed tool invocation; the latter does not prove an external mutation. */
export type EffectRecord = EffectOrigin &
  ({ kind: "file"; paths: string[]; unmapped: number } | { kind: "tool" });

type Effects = NonNullable<ChildTask["effects"]>;
function stableId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && Boolean(value.trim());
}
function fullItems(turn: Record<string, unknown> | undefined): unknown[] | undefined {
  if (
    turn &&
    (turn.itemsView === undefined || turn.itemsView === "full") &&
    Array.isArray(turn.items)
  )
    return turn.items;
}

function fileKey(workspace: string, path: unknown) {
  if (
    typeof path !== "string" ||
    !path.length ||
    path.length > 4096 ||
    /[\p{Cc}\p{Cf}]/u.test(path)
  )
    return;
  // The child and parent CWDs have already been matched to the same canonical workspace.
  // Match lexical paths only: no file probes, symlink traversal or on-disk attribution.
  if (
    process.platform === "win32" &&
    ((win32.isAbsolute(path) && win32.parse(path).root.length < 2) ||
      /^(?:\\\\[?.]\\|[A-Za-z]:(?![\\/]))/u.test(path) ||
      path.replace(/^[A-Za-z]:/u, "").includes(":"))
  )
    return;
  const inside = relative(workspace, resolve(workspace, path));
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return;
  if (process.platform === "win32" && inside.split(sep).some((part) => /[. ]$/u.test(part))) return;
  return createHmac("sha256", pathKey)
    .update(workspace)
    .update("\0")
    .update(process.platform === "win32" ? inside.toLowerCase() : inside)
    .digest("hex");
}

/** Verify candidate turn IDs against the whole bounded snapshot, not only the effects window. */
export function uniqueRecentTurnIds(turns: readonly unknown[]) {
  const unique = new Set<string>();
  if (turns.length > maxIdentityTurns) return unique;
  for (const raw of turns.slice(-maxTurns)) {
    const id = asRecord(raw)?.id;
    if (stableId(id)) unique.add(id);
  }
  const seen = new Set<string>();
  for (const raw of turns) {
    const id = asRecord(raw)?.id;
    if (typeof id !== "string" || !unique.has(id)) continue;
    if (seen.has(id)) unique.delete(id);
    else seen.add(id);
  }
  return unique;
}

export function readChildEffects(
  threadId: string,
  turns: readonly unknown[],
  workspace: string,
  unique = uniqueRecentTurnIds(turns),
) {
  const records: EffectRecord[] = [];
  const paths = new Set<string>();
  const pathsByTurn = new Map<string, Set<string>>();
  let budget = maxItems;
  let changesBudget = maxScannedChanges;
  let coverage: Effects["coverage"] = turns.length ? "complete" : "unavailable";
  let sawItems = false;
  let tools = 0;
  if (turns.length > maxTurns) coverage = "partial";
  for (const raw of turns.slice(-maxTurns).reverse()) {
    const turn = asRecord(raw);
    const turnId = turn?.id;
    const items = fullItems(turn);
    if (!stableId(turnId) || !items || !unique.has(turnId)) {
      coverage = "partial";
      continue;
    }
    sawItems = true;
    if (items.length > budget) coverage = "partial";
    const recent = items.slice(Math.max(0, items.length - budget));
    budget -= recent.length;
    if (!recent.length) continue;
    if (items.length > maxIdentityItems) {
      coverage = "partial";
      continue;
    }
    // Check projected IDs against the full turn so an older duplicate cannot
    // become trusted just because the effects scan excluded it.
    const uniqueItems = new Set<string>();
    for (const rawItem of recent) {
      const id = asRecord(rawItem)?.id;
      if (stableId(id)) uniqueItems.add(id);
    }
    const seen = new Set<string>();
    for (const rawItem of items) {
      const id = asRecord(rawItem)?.id;
      if (typeof id !== "string" || !uniqueItems.has(id)) continue;
      if (seen.has(id)) uniqueItems.delete(id);
      else seen.add(id);
    }
    for (const rawItem of recent.reverse()) {
      const item = asRecord(rawItem);
      const itemId = item?.id;
      if (!stableId(itemId) || !uniqueItems.has(itemId)) {
        coverage = "partial";
        continue;
      }
      if (
        item?.type !== "fileChange" &&
        item?.type !== "commandExecution" &&
        item?.type !== "mcpToolCall" &&
        item?.type !== "dynamicToolCall"
      )
        continue;
      if (item.status !== "completed") {
        // Failure or pending activity cannot establish absence of impact.
        if (item.status !== "declined") coverage = "partial";
        continue;
      }
      if (records.length >= maxRecords) {
        coverage = "partial";
        break;
      }
      const origin = { threadId, turnId, itemId };
      if (item.type !== "fileChange") {
        records.push({ ...origin, kind: "tool" });
        tools++;
        continue;
      }
      if (
        !Array.isArray(item.changes) ||
        item.changes.length > Math.min(maxChanges, changesBudget)
      ) {
        coverage = "partial";
        continue;
      }
      changesBudget -= item.changes.length;
      const changed = new Set<string>();
      let unmapped = 0;
      let malformed = false;
      for (const rawChange of item.changes as unknown[]) {
        const change = asRecord(rawChange);
        const kind = asRecord(change?.kind);
        if (
          typeof change?.path !== "string" ||
          typeof change.diff !== "string" ||
          (kind?.type !== "add" && kind?.type !== "delete" && kind?.type !== "update") ||
          (kind.type === "update" && kind.move_path !== null && typeof kind.move_path !== "string")
        ) {
          malformed = true;
          break;
        }
        const from = fileKey(workspace, change.path);
        const move = kind.type === "update" ? kind.move_path : null;
        const to = move === null ? undefined : fileKey(workspace, move);
        if (!from || (move !== null && !to)) {
          coverage = "partial";
          unmapped++;
        }
        if (from) changed.add(from);
        if (to) changed.add(to);
      }
      // Changes are one complete snapshot. A malformed row invalidates its receipt;
      // unlike a well-formed path outside the workspace, it is not an unmapped path.
      if (malformed) {
        coverage = "partial";
        continue;
      }
      if (changed.size || unmapped) {
        records.push({ ...origin, kind: "file", paths: [...changed], unmapped });
        if (changed.size) {
          let turnPaths = pathsByTurn.get(turnId);
          if (!turnPaths) pathsByTurn.set(turnId, (turnPaths = new Set()));
          for (const path of changed) {
            paths.add(path);
            turnPaths.add(path);
          }
        }
      }
    }
  }
  const summary: Effects = {
    coverage: sawItems ? coverage : "unavailable",
    files: paths.size,
    tools,
  };
  return { summary, records, paths, pathsByTurn };
}

export function readChildResult(turn: Record<string, unknown> | undefined): ChildTask["result"] {
  const items = fullItems(turn);
  if (!items || items.length > maxIdentityItems) return;
  for (const raw of items.slice(-maxItems).reverse()) {
    const item = asRecord(raw);
    if (item?.type !== "agentMessage" || item.phase !== "final_answer") continue;
    const moderation = asRecord(item.moderation);
    const display = asRecord(moderation?.display);
    if (moderation?.moderated === true || (display && display.mode !== "show")) return;
    const { id, text } = item;
    if (!stableId(id) || typeof text !== "string") return;
    // The candidate is recent, but conflicting IDs may appear anywhere in the turn.
    let seen = false;
    for (const rawItem of items) {
      if (asRecord(rawItem)?.id !== id) continue;
      if (seen) return;
      seen = true;
    }
    const preview = text
      .slice(0, maxResult)
      .replace(/[\p{Cf}\p{Cc}]/gu, " ")
      .trim();
    if (preview) return { text: preview, truncated: text.length > maxResult };
    return;
  }
}
