import type { AutoReviewPrerequisites } from "@shared/settings/autoReviewPrerequisites";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

export async function diagnoseAutoReviewPrerequisites(
  workspacePath: string,
): Promise<AutoReviewPrerequisites> {
  if (!isDesktop) throw new Error("需要桌面宿主检查自动审核前提。");
  const rpc = await getDesktopRpc();
  return rpc.request.diagnoseAutoReviewPrerequisites({ workspacePath });
}
