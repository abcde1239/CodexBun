import type { MainChatPermissionMode } from "@shared/settings/permissions";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

// Discovery is read-only: it must not open a thread or install a policy.
export async function getMainChatPermissionModes(
  workspacePath: string,
): Promise<MainChatPermissionMode[]> {
  if (!isDesktop) throw new Error("需要桌面宿主确认可用权限。");
  const rpc = await getDesktopRpc();
  return rpc.request.getMainChatPermissionModes({ workspacePath });
}
