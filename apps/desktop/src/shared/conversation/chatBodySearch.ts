export const maxChatBodyQuery = 120;

export type ChatBodyHit = {
  workspacePath: string;
  projectName: string;
  threadId: string;
  turnId: string;
  title: string;
  snippet: { before: string; match: string; after: string };
};

export type ChatBodySearchRequest =
  | { kind: "start"; id: string; query: string }
  | { kind: "next" | "cancel"; id: string };

export type ChatBodySearchPage = {
  hits: ChatBodyHit[];
  more: boolean;
  partial: ("limit" | "unavailable" | "timeout")[];
} | null;
