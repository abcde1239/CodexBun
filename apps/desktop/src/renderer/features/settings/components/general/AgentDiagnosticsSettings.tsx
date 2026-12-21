import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AgentDiagnosticsRequest } from "@shared/desktopRpc";
import type { DiagnosticsExportResult, DiagnosticsStatus } from "@shared/diagnostics";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { diagnosticsMessages } from "./aboutLocale";

const exportModes = [
  { value: "aggregate", label: diagnosticsMessages.aggregate },
  { value: "details", label: diagnosticsMessages.details },
];
const exportMessages: Record<DiagnosticsExportResult["status"], string> = {
  exported: diagnosticsMessages.exported,
  cancelled: diagnosticsMessages.cancelled,
  busy: diagnosticsMessages.busy,
  disabled: diagnosticsMessages.disabled,
  failed: diagnosticsMessages.failed,
};

// Each WebView has its own module state. Remounting About does not transfer export ownership.
let ownExportPending = false;
const exportListeners = new Set<() => void>();
function setOwnExportPending(value: boolean) {
  ownExportPending = value;
  for (const listener of exportListeners) listener();
}
function subscribeOwnExport(listener: () => void) {
  exportListeners.add(listener);
  return () => {
    exportListeners.delete(listener);
  };
}

export function AgentDiagnosticsSettings() {
  const [status, setStatus] = useState<DiagnosticsStatus>();
  const [includeDetails, setIncludeDetails] = useState(false);
  const [pending, setPending] = useState(false);
  const exportPending = useSyncExternalStore(subscribeOwnExport, () => ownExportPending);
  const [message, setMessage] = useState("");
  const statusRevision = useRef(0);

  async function send(command: AgentDiagnosticsRequest) {
    const revision = statusRevision.current;
    const reading = command.action === "read";
    const exporting = command.action === "export";
    if (exporting && ownExportPending) return;
    if (!reading) {
      setMessage("");
      if (exporting) {
        setOwnExportPending(true);
        setIncludeDetails(false);
      } else setPending(true);
    }
    try {
      const response = await (
        await getDesktopRpc()
      ).request.agentDiagnostics(command, exporting ? { maxRequestTime: Infinity } : undefined);
      if (response.kind === "export") {
        setMessage(exportMessages[response.result.status]);
      } else if (revision === statusRevision.current) {
        setStatus(response.status);
        if (!response.status.enabled) setIncludeDetails(false);
        if (reading) setMessage("");
      }
    } catch {
      if (!reading || revision === statusRevision.current)
        setMessage(exporting ? exportMessages.failed : diagnosticsMessages.diagnosticsError);
    } finally {
      if (exporting) setOwnExportPending(false);
      else if (!reading) setPending(false);
    }
  }

  useEffect(() => {
    function changed(event: Event) {
      const { detail } = event as CustomEvent<DiagnosticsStatus>;
      if (!detail) return;
      statusRevision.current++;
      setStatus(detail);
      if (!detail.enabled) setIncludeDetails(false);
    }
    window.addEventListener("codexbun-agent-diagnostics", changed);
    void send({ action: "read" });
    return () => {
      statusRevision.current++;
      window.removeEventListener("codexbun-agent-diagnostics", changed);
    };
  }, []);

  const exporting = exportPending || status?.exporting;
  return (
    <section className="about-agent-diagnostics" aria-label={diagnosticsMessages.diagnosticsTitle}>
      <div className="settings-center-form-row">
        <span>
          <strong>{diagnosticsMessages.diagnosticsTitle}</strong>
          <span>{diagnosticsMessages.diagnosticsDescription}</span>
          <span aria-live="polite">
            {status
              ? status.enabled
                ? diagnosticsMessages.collecting
                : diagnosticsMessages.notEnabled
              : message || (
                  <LoadingSkeleton scene="label" label={diagnosticsMessages.readingDiagnostics} />
                )}
          </span>
        </span>
        {status ? (
          <button
            type="button"
            className="settings-center-action"
            disabled={pending}
            onClick={() => void send({ action: status.enabled ? "stop" : "enable" })}
          >
            {status.enabled
              ? diagnosticsMessages.stopAndClear
              : diagnosticsMessages.consentAndEnable}
          </button>
        ) : (
          message && (
            <button
              type="button"
              className="settings-center-action"
              onClick={() => void send({ action: "read" })}
            >
              {diagnosticsMessages.retryDiagnostics}
            </button>
          )
        )}
      </div>
      {status?.enabled && (
        <>
          <SettingsSelectRow
            title={diagnosticsMessages.exportContents}
            value={includeDetails ? "details" : "aggregate"}
            options={exportModes}
            disabled={pending || exporting}
            onChange={(value) => setIncludeDetails(value === "details")}
          />
          <div className="settings-center-form-row">
            <span>
              <strong>{diagnosticsMessages.manualExport}</strong>
              <span>{diagnosticsMessages.manualExportDescription}</span>
            </span>
            <button
              type="button"
              className="settings-center-action"
              disabled={pending || (exporting && !exportPending)}
              aria-label={exportPending ? diagnosticsMessages.cancelDiagnosticsExport : undefined}
              onClick={() =>
                void send(
                  exportPending ? { action: "cancelExport" } : { action: "export", includeDetails },
                )
              }
            >
              {exporting && <span className="about-diagnostics-spinner" aria-hidden="true" />}
              {exportPending
                ? diagnosticsMessages.cancelExport
                : exporting
                  ? diagnosticsMessages.exporting
                  : diagnosticsMessages.chooseFolderAndExport}
            </button>
          </div>
        </>
      )}
      {status && message && (
        <Notification
          type={
            message === exportMessages.exported
              ? "success"
              : message === exportMessages.cancelled
                ? "info"
                : message === exportMessages.busy
                  ? "warning"
                  : "error"
          }
          onClose={() => setMessage("")}
        >
          {message}
        </Notification>
      )}
    </section>
  );
}
