export type FileMutation =
  | { kind: "create"; path: string; text: string }
  | { kind: "directory"; path: string }
  | { kind: "rename"; path: string; revision: string; destination: string }
  | { kind: "delete"; path: string; revision: string };
export type FileIndexResult = {
  matches: { path: string; line?: number; preview?: string }[];
  total: number;
  indexed: number;
  excludedContents: number;
  updatedAt: number;
  nextCursor?: number;
};
export type FileManagementRequests = {
  getProjectFileEntry: {
    params: { workspacePath: string; path: string };
    response: { path: string; revision: string; size: number };
  };
  mutateProjectFile: {
    params: { workspacePath: string; action: FileMutation };
    response: { path: string | null } | null;
  };
  searchProjectIndex: {
    params: {
      workspacePath: string;
      query: string;
      contents: boolean;
      /**
       * Rank up to 12 suggestions from the first 20,000 eligible paths in walk order.
       * Counts refer to that snapshot; contents, cursor, and refresh are ignored.
       */
      composer?: true;
      cursor?: number;
      refresh?: boolean;
    };
    response: FileIndexResult;
  };
};
