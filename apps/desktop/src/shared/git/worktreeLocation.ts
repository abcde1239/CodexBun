export type WorktreeLocationMode = "sibling" | "managed" | "custom";

export type WorktreeLocation = {
  revision: string;
  mode: WorktreeLocationMode;
  /** The host supplies the display path. The sibling location depends on the project. */
  path: string | null;
};

export type ChooseWorktreeLocation = { mode: WorktreeLocationMode; revision: string };
