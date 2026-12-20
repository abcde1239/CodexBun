export type CliUpdateNotice = { phase: "updating"; version: string } | null;
export type CliUpdateState = {
  enabled: boolean;
  phase: "idle" | "checking" | "updating" | "error";
  version: string | null;
  checkedAt: number | null;
  error: string | null;
};
