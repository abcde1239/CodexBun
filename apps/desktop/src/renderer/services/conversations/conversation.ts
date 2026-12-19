import type {
  CancelQueuedMessage,
  DecideFileApproval,
  DecideCommandApproval,
  EditQueuedMessage,
  InterruptTurn,
  QueueMessage,
  RestoredTurn,
  SteerTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import type { ChildThreadRoute, ThreadPeekRequest } from "@shared/workspace/workspace.ts";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

export { subscribeConversation } from "../platform/electrobun";

export async function submitMessage(params: SubmitMessage) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中发送消息。");
  const rpc = await getDesktopRpc();
  return rpc.request.submitMessage(params);
}

export async function decideCommandApproval(params: DecideCommandApproval) {
  const rpc = await getDesktopRpc();
  return rpc.request.decideCommandApproval(params);
}

export async function decideFileApproval(params: DecideFileApproval) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中处理审批。");
  const rpc = await getDesktopRpc();
  return rpc.request.decideFileApproval(params);
}

export async function interruptTurn(params: InterruptTurn) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中停止回复。");
  const rpc = await getDesktopRpc();
  return rpc.request.interruptTurn(params);
}

export async function steerTurn(params: SteerTurn) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中引导回复。");
  const rpc = await getDesktopRpc();
  return rpc.request.steerTurn(params);
}

export async function queueMessage(params: QueueMessage) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中排队发送消息。");
  const rpc = await getDesktopRpc();
  return rpc.request.queueMessage(params);
}

export async function cancelQueuedMessage(params: CancelQueuedMessage) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中取消排队消息。");
  const rpc = await getDesktopRpc();
  return rpc.request.cancelQueuedMessage(params);
}

export async function editQueuedMessage(params: EditQueuedMessage) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中修改排队消息。");
  const rpc = await getDesktopRpc();
  return rpc.request.editQueuedMessage(params);
}

export async function peekWorkspaceThread(params: ThreadPeekRequest) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中预览会话。");
  const rpc = await getDesktopRpc();
  return rpc.request.peekWorkspaceThread(params, { maxRequestTime: 20_000 });
}

export async function getEarlierHistory(
  workspacePath: string,
  threadId: string,
  before: string,
  limit: 3 | 4,
) {
  const rpc = await getDesktopRpc();
  const rows = await rpc.request.getConversationHistory(
    { workspacePath, earlier: { threadId, before, limit } },
    { maxRequestTime: 16000 },
  );
  if (
    !Array.isArray(rows) ||
    rows.some((row) => row.threadId !== threadId) ||
    rows[0]?.historyBefore === before
  )
    throw Error("Invalid earlier page");
  return rows;
}

export async function getConversationHistory(
  workspacePath: string,
  observeModel?: (value: import("@shared/composer/composerModel").ModelDisplay) => void,
  observeThread?: (value: string) => void,
  observeMobile?: (
    value: import("@shared/conversation/conversation.ts").DesktopConversationEvent[],
  ) => void,
  observeChildRoute?: (value: ChildThreadRoute) => void,
): Promise<RestoredTurn[]> {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中读取对话记录。");
  const rpc = await getDesktopRpc();
  // A cold App Server resume can exceed the ordinary five-second RPC deadline.
  const response = await rpc.request.getConversationHistory(
    { workspacePath },
    { maxRequestTime: 60_000 },
  );
  if (Array.isArray(response)) return response;
  if (response.modelDisplay) observeModel?.(response.modelDisplay);
  if (response.threadId) observeThread?.(response.threadId);
  if (response.mobileEvents) observeMobile?.(response.mobileEvents);
  if (response.threadId && response.childRoute) observeChildRoute?.(response.childRoute);
  return response.turns;
}

export async function listRecoveredQueue(params: { workspacePath: string; threadId: string }) {
  if (!isDesktop) return [];
  const rpc = await getDesktopRpc();
  return rpc.request.listRecoveredQueue(params);
}

export async function removeRecoveredQueue(params: {
  workspacePath: string;
  threadId: string;
  id: string;
}) {
  if (!isDesktop) throw new Error("请在桌面端移除暂停消息。");
  const rpc = await getDesktopRpc();
  return rpc.request.removeRecoveredQueue(params);
}
