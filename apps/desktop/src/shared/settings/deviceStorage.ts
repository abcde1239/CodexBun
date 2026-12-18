export type StorageCategory =
  | "sessions"
  | "archivedSessions"
  | "localChats"
  | "codexWorktrees"
  | "managedWorktrees"
  | "worktreeSnapshots"
  | "threads"
  | "usage"
  | "pets";
export const archiveAgeDays = [30, 90, 180] as const;
export type ArchiveAge = (typeof archiveAgeDays)[number];
export type ArchivedStorageRequest =
  | { action: "inspect"; days: ArchiveAge }
  | { action: "dispose"; version: string; keys: string[] };
export type ArchivedStorageFile = {
  key: string;
  title: string;
  directory: string;
  name: string;
  bytes: number;
};
export type ArchivedStorageResult =
  | { status: "preview"; version: string; files: ArchivedStorageFile[]; partial: boolean }
  | { status: "changed" }
  | { status: "disposed"; deleted: number; bytes: number; failed: string[]; retained: string[] };
export type StorageMeasurement = {
  archivedRollouts?: { days: number; files: number; bytes: number }[];
  category: StorageCategory;
  path: string;
  files: number;
  bytes: number;
  partial: boolean;
};
export type SidebarCachePreview = { bytes: number; version: string };
export type DeviceStorageReport = {
  rows: StorageMeasurement[];
  sidebarCache: SidebarCachePreview | null;
  sidebarCacheUnavailable: boolean;
};
