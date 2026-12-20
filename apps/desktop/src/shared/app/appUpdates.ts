export type UpdateMode = "download" | "notify" | "manual";
export type UpdateAction =
  | { action: "read" | "check" | "download" | "reveal" | "install" | "cancel" }
  | { action: "mode"; mode: UpdateMode };
export type UpdateState = {
  mode: UpdateMode;
  phase:
    | "disabled"
    | "idle"
    | "checking"
    | "latest"
    | "available"
    | "downloading"
    | "installing"
    | "ready"
    | "error";
  checkedAt?: number;
  version?: string;
  progress?: number;
};
