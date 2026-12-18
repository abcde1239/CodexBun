import type { ComputerApprovalRequest } from "@codexbun/mobile-protocol/computerApproval";
import type { ComputerTarget } from "../../platform/computer/target.ts";

export type ComputerActionGuard = () => void;
export type ComputerActionRequest = {
  command: string;
  reason: string;
  computerTarget?: ComputerTarget;
  oneShot?: true;
  approval: ComputerApprovalRequest;
  taskKey?: string;
  /** Turn-owned capability approvals; the approval gate binds them to a turn, target and recipient. */
  turnGrants?: Set<string>;
  /** Exact discovery scope or an independently verified target instance and context. */
  sessionBinding?: { kind: "discovery" | "target"; scope: string };
  revalidate?: () => Promise<void>;
};
export type AuthorizeComputerAction = (
  details: ComputerActionRequest,
  lifetime?: AbortSignal,
) => Promise<void | ComputerActionGuard>;

const computerMention = /@computer(?![\p{L}\p{N}_-])/iu;

export function computerInstruction(text: string) {
  if (typeof text !== "string" || !computerMention.test(text))
    throw new Error("请从候选列表选择 @Computer。");
  const instruction = text.replace(computerMention, " ").replace(/\s+/gu, " ").trim() || "查看";
  if (instruction.length > 2048 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(instruction))
    throw new Error("电脑任务应在 2048 字以内，且不能包含控制字符。");
  return instruction;
}
