import type { AnswerPlanQuestion } from "@shared/conversation/conversation";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";
import { displayReads } from "../displayReads";
import { observeResourceChanges } from "../composer/resourceEvents";

const availability = displayReads<boolean>(60_000, (available) => available);
observeResourceChanges(availability.clear);

export async function getPlanModeAvailability(workspacePath: string) {
  if (!isDesktop) return false;
  return availability.read(workspacePath, async () => {
    const rpc = await getDesktopRpc();
    const result = await rpc.request.getPlanModeAvailability(
      { workspacePath },
      { maxRequestTime: 15_000 },
    );
    return result.available === true;
  });
}

export async function answerPlanQuestion(params: AnswerPlanQuestion) {
  if (!isDesktop) throw new Error("请在桌面窗口中回答问题。");
  const rpc = await getDesktopRpc();
  return rpc.request.answerPlanQuestion(params);
}
