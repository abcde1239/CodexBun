import { createContext } from "react";
import { checkMatchesCommand, type CheckResult } from "@codexbun/mobile-protocol/checks";
import { projectCheckEvidence, type CheckRef } from "@codexbun/presentation/checks";
import type { ChatState } from "./chatState";
import type { CommandItem } from "../utils/timelineItems";

type Turn = ChatState["turns"][number];
const noChanges: ReadonlySet<string> = new Set();
export const ThreadCheckChanges = createContext(noChanges);

function checkKey({ threadId, turnId, itemId }: CheckRef) {
  return JSON.stringify([threadId, turnId, itemId]);
}

export function loadedCheckChanges(turns: readonly Turn[]): ReadonlySet<string> {
  let changed: Set<string> | undefined;
  for (const turn of turns) {
    for (const item of turn.items) {
      if (item.kind !== "fileChange" || !item.final || item.status !== "completed") continue;
      for (const ref of item.checksChanged ?? []) {
        if (ref.threadId === turn.threadId) (changed ??= new Set()).add(checkKey(ref));
      }
    }
  }
  return changed ?? noChanges;
}

export function readTurnCheck(turn: Turn, item: CommandItem, changed?: ReadonlySet<string>) {
  const check = item.check;
  if (
    !check ||
    !checkMatchesCommand(check, item) ||
    !turn.threadId ||
    !turn.turnId ||
    check.threadId !== turn.threadId ||
    check.turnId !== turn.turnId ||
    check.itemId !== item.itemId
  )
    return;
  return projectCheckEvidence(check, {
    interrupted: turn.status === "interrupted" && !item.final,
    changedAfter: changed?.has(checkKey(check)),
  });
}

export function latestThreadCheck(
  turns: readonly Turn[],
  threadId: string,
  changed: ReadonlySet<string>,
) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.threadId !== threadId || !turn.turnId) continue;
    for (let j = turn.items.length - 1; j >= 0; j--) {
      const item = turn.items[j];
      if (item.kind !== "command") continue;
      const check = readTurnCheck(turn, item, changed);
      if (check) return check;
    }
  }
}

const outcomes: Record<CheckResult["outcome"], string> = {
  passed: "通过",
  failed: "失败",
  declined: "已拒绝",
  cancelled: "已取消",
  notRun: "未运行",
  unknown: "结果未知",
};

export function checkTitle(check: CheckResult) {
  return `${check.label} · ${outcomes[check.outcome]}`;
}
export function checkFreshness(check: CheckResult) {
  return check.freshness === "changedAfter" ? "检查后有改动" : "当前适用性未知";
}
