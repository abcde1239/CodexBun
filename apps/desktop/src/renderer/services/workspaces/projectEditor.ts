import type { UpdateProjectSourceDirectoriesRequest } from "@shared/workspace/workspace";
import { getDesktopRpc } from "../platform/electrobun";

export async function pickProjectSourceDirectory(workspacePath: string) {
  const rpc = await getDesktopRpc();
  return rpc.request.pickProjectSourceDirectory({ workspacePath }, { maxRequestTime: Infinity });
}

export async function saveProjectSourceSettings(request: UpdateProjectSourceDirectoriesRequest) {
  const rpc = await getDesktopRpc();
  return rpc.request.updateProjectSourceDirectories(request);
}

export async function removeSavedProject(workspacePath: string) {
  const rpc = await getDesktopRpc();
  return rpc.request.removeSavedProject({ workspacePath }, { maxRequestTime: Infinity });
}
