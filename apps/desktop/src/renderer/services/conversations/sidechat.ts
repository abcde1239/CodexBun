import type {
  AttachedThreadQuery,
  AttachedHistoryQuery,
  SideChatRequest,
  SideChatResult,
} from "@shared/conversation/sidechat";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

export async function listAttachedThreads(params: AttachedThreadQuery) {
  if (!isDesktop) return [];
  return (await getDesktopRpc()).request.listAttachedThreads(params, { maxRequestTime: 30_000 });
}
export async function readAttachedThread(params: AttachedHistoryQuery) {
  if (!isDesktop) throw new Error("请在桌面端打开侧聊。");
  return (await getDesktopRpc()).request.readAttachedThread(params, { maxRequestTime: 50_000 });
}

export async function sendSideChat(params: SideChatRequest): Promise<SideChatResult> {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中发送侧聊消息。");
  // This RPC returns the completed turn, not an acknowledgment. Reset can cancel it.
  return (await getDesktopRpc()).request.sendSideChat(params, { maxRequestTime: Infinity });
}

export async function resetSideChat(
  workspacePath: string,
  conversationId?: string,
  detach?: true,
): Promise<void> {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中重置侧聊。");
  await (
    await getDesktopRpc()
  ).request.resetSideChat({ workspacePath, conversationId, detach }, { maxRequestTime: 30_000 });
}
