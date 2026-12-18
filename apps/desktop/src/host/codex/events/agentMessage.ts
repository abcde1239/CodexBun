import type { AgentMessagePhase } from "@shared/conversation/conversation.ts";

export function readAgentMessagePhase(phase: unknown): { phase?: AgentMessagePhase } {
  return phase === "commentary" || phase === "final_answer" ? { phase } : {};
}
