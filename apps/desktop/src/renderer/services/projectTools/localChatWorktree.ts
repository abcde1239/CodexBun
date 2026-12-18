import type {
  CreatedManagedWorktree,
  LocalChatWorktreeRequest,
} from "@shared/git/localChatWorktree.ts";
import { getDesktopRpc } from "../platform/electrobun";

export async function getLocalChatWorktreeOptions(workspacePath: string) {
  return (await getDesktopRpc()).request.getLocalChatWorktreeOptions(
    { workspacePath },
    { maxRequestTime: 15_000 },
  );
}

export async function createLocalChatWorktree(request: LocalChatWorktreeRequest) {
  return (await getDesktopRpc()).request.createLocalChatWorktree(request, {
    maxRequestTime: Infinity,
  });
}

export async function createManagedWorktree(
  request: LocalChatWorktreeRequest,
): Promise<CreatedManagedWorktree | null> {
  return (await getDesktopRpc()).request.createManagedWorktree(request, {
    maxRequestTime: Infinity,
  });
}

export async function archiveManagedWorktree(workspacePath: string, worktreePath: string) {
  return (await getDesktopRpc()).request.archiveManagedWorktree(
    { workspacePath, worktreePath },
    { maxRequestTime: Infinity },
  );
}
