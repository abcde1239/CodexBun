import type {
  ThreadActionRequest,
  ProjectRoute,
  ThreadSelection,
  Workspace,
  WorkspacePickerSelection,
  WorkspaceThreads,
} from "@shared/workspace/workspace.ts";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

export async function getWorkspace(): Promise<Workspace | null> {
  if (!isDesktop) return null;
  // Include connection setup in the read deadline.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Workspace read timed out.")), 5_000);
  });
  try {
    const read = getDesktopRpc().then((rpc) => rpc.request.getWorkspace());
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function startLocalChat(threadId?: string) {
  const rpc = await getDesktopRpc();
  return rpc.request.startLocalChat(threadId ? { threadId } : undefined, {
    maxRequestTime: Infinity,
  });
}

export async function selectWorkspace(
  selection?: WorkspacePickerSelection,
): Promise<Workspace | null> {
  if (!isDesktop) return null;
  const rpc = await getDesktopRpc();
  return rpc.request.selectWorkspace(selection, { maxRequestTime: Infinity });
}

export async function getWorkspaceThreadSnapshot(
  workspacePath: string,
): Promise<WorkspaceThreads | null> {
  try {
    const rpc = await getDesktopRpc();
    return await rpc.request.getWorkspaceThreadSnapshot({ workspacePath });
  } catch {
    // An older host may reject an unknown method. This optional read must never block the list.
    return null;
  }
}

export async function listWorkspaceThreads(workspacePath: string, repair = false) {
  const rpc = await getDesktopRpc();
  return rpc.request.listWorkspaceThreads(
    { workspacePath, ...(repair ? { repair } : {}) },
    { maxRequestTime: 15_000 },
  );
}

export async function activateWorkspaceThread(selection: ThreadSelection) {
  const rpc = await getDesktopRpc();
  // Wait for the previous engine to close before acknowledging the new selection.
  return rpc.request.activateWorkspaceThread(selection, { maxRequestTime: Infinity });
}

export async function editWorkspaceThread(request: ThreadActionRequest) {
  const rpc = await getDesktopRpc();
  return rpc.request.editWorkspaceThread(request);
}

export async function listSavedProjects() {
  const rpc = await getDesktopRpc();
  return rpc.request.listSavedProjects();
}

export async function listSavedLocalChats() {
  const rpc = await getDesktopRpc();
  return rpc.request.listSavedLocalChats();
}

export async function getProjectThreads(workspacePath: string) {
  const rpc = await getDesktopRpc();
  return rpc.request.getProjectThreads({ workspacePath }, { maxRequestTime: 15_000 });
}

export async function openSavedProject(
  workspacePath: string,
  threadId?: string | null,
): Promise<ProjectRoute> {
  const rpc = await getDesktopRpc();
  return rpc.request.openSavedProject({ workspacePath, threadId }, { maxRequestTime: Infinity });
}

export async function openInOfficialCodex(workspacePath: string, threadId: string) {
  const rpc = await getDesktopRpc();
  return rpc.request.openInOfficialCodex({ workspacePath, threadId }, { maxRequestTime: 22_000 });
}
