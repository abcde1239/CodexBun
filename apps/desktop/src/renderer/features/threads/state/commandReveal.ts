import { createContext } from "react";

export type CommandTarget = { threadId: string; turnId: string; itemId: string };

// The summary is rendered inside Chat, which already owns the mounted transcript.
export const RevealCommand = createContext<((target: CommandTarget) => void) | undefined>(
  undefined,
);
