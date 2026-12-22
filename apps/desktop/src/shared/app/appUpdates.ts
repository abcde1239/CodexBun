export type UpdateMode = "download" | "notify" | "manual";
export type DriverUpdate = {
  installed: string;
  target?: string;
  updating?: boolean;
  error?: "busy" | "failed";
};
export type UpdateAction =
  | { action: "updateDriver"; target: string }
  | { action: "read" | "check" | "download" | "reveal" | "install" | "cancel" }
  | { action: "mode"; mode: UpdateMode };
export type UpdateState = {
  driver?: DriverUpdate;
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
