export const recoveryAges = [30, 60, 90] as const;
export const recoveryKeepCounts = [0, 1, 3, 5, 10] as const;
export type WorktreeRecoveryPolicy = {
  enabled: boolean;
  days: (typeof recoveryAges)[number];
  keepRecent?: (typeof recoveryKeepCounts)[number];
  revision: string;
};
export type WorktreeRecoveryState = WorktreeRecoveryPolicy & {
  candidates?: { path: string; repo: string }[];
  snapshots: { id: string; path: string; repo: string; savedAt: number }[];
};
export type WorktreeRecoveryRequests = {
  adoptWorktreeForRecovery: {
    params: { path: string; repo: string };
    response: WorktreeRecoveryState;
  };
  getWorktreeRecovery: { params: undefined; response: WorktreeRecoveryState };
  setWorktreeRecovery: { params: WorktreeRecoveryPolicy; response: WorktreeRecoveryState };
  collectOldWorktrees: {
    params: undefined;
    response: { state: WorktreeRecoveryState; collected: number; skipped: number };
  };
  restoreWorktreeSnapshot: { params: { id: string }; response: WorktreeRecoveryState };
};
