import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AgentDiagnosticsRequest } from "@shared/desktopRpc";
import type { DiagnosticsExportResult, DiagnosticsStatus } from "@shared/diagnostics";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";

const exportModes = [
  { value: "aggregate", label: "仅聚合（默认）" },
  { value: "details", label: "聚合与脱敏明细" },
];
const exportMessages: Record<DiagnosticsExportResult["status"], string> = {
  exported: "诊断 ZIP 已导出到所选文件夹。",
  cancelled: "已取消导出。",
  busy: "已有诊断导出正在进行。",
  disabled: "诊断已停止，未导出文件。",
  failed: "未能导出诊断，请重试。",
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
        setMessage(exporting ? exportMessages.failed : "暂时无法操作本地诊断，请重试。");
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
    <section className="about-agent-diagnostics" aria-label="本地 Agent 运行诊断">
      <div className="settings-center-form-row">
        <span>
          <strong>本地 Agent 运行诊断</strong>
          <span>
            仅在本次运行中将脱敏的执行信息保存在本机内存，不自动上传。停止会清空内存，不删除已导出的文件。
          </span>
          <span aria-live="polite">
            {status
              ? status.enabled
                ? "正在采集"
                : "未开启"
              : message || <LoadingSkeleton scene="label" label="正在读取诊断状态" />}
          </span>
        </span>
        {status ? (
          <button
            type="button"
            className="settings-center-action"
            disabled={pending}
            onClick={() => void send({ action: status.enabled ? "stop" : "enable" })}
          >
            {status.enabled ? "停止并清空" : "同意并开启"}
          </button>
        ) : (
          message && (
            <button
              type="button"
              className="settings-center-action"
              onClick={() => void send({ action: "read" })}
            >
              重试读取状态
            </button>
          )
        )}
      </div>
      {status?.enabled && (
        <>
          <SettingsSelectRow
            title="导出内容"
            value={includeDetails ? "details" : "aggregate"}
            options={exportModes}
            disabled={pending || exporting}
            onChange={(value) => setIncludeDetails(value === "details")}
          />
          <div className="settings-center-form-row">
            <span>
              <strong>手动导出</strong>
              <span>在所选文件夹中创建一个新命名的 ZIP，不覆盖已有文件。</span>
            </span>
            <button
              type="button"
              className="settings-center-action"
              disabled={pending || (exporting && !exportPending)}
              aria-label={exportPending ? "取消诊断导出" : undefined}
              onClick={() =>
                void send(
                  exportPending ? { action: "cancelExport" } : { action: "export", includeDetails },
                )
              }
            >
              {exporting && <span className="about-diagnostics-spinner" aria-hidden="true" />}
              {exportPending ? "取消导出" : exporting ? "导出中" : "选择文件夹并导出"}
            </button>
          </div>
        </>
      )}
      <div role="status" className="about-agent-diagnostics-status">
        {status && message}
      </div>
    </section>
  );
}
