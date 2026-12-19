export type DiagnosticsStatus = { enabled: boolean; exporting: boolean };
export type DiagnosticsExportOptions = { includeDetails?: boolean };
export type DiagnosticsExportResult = {
  status: "exported" | "cancelled" | "busy" | "disabled" | "failed";
};
