import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CliDiagnostic } from "@shared/app/cliDiagnostic";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { CliManagementSettings } from "./CliManagementSettings";

const installCommand = "npm install -g @openai/codex";

export function CliDiagnosticSettings() {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<CliDiagnostic>();
  const [error, setError] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [changing, setChanging] = useState(false);
  const [pathError, setPathError] = useState("");
  const pending = useRef(false);
  const refreshDiagnostic = useCallback(() => {
    setResult(undefined);
    setError(false);
    setCopyStatus("");
    retry((value) => value + 1);
  }, []);
  async function choose(action: "choose" | "reset") {
    if (!result?.selection || result.selection.locked || pending.current) return;
    pending.current = true;
    setChanging(true);
    setPathError("");
    try {
      const { request } = await getDesktopRpc();
      await request.chooseCodexCliPath(
        { action, expected: result.selection.path },
        { maxRequestTime: Infinity },
      );
    } catch (cause) {
      setPathError(cause instanceof Error ? cause.message : "未能更改启动路径，请重试。");
    } finally {
      refreshDiagnostic();
      pending.current = false;
      setChanging(false);
    }
  }
  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.diagnoseCodexCli(undefined, { maxRequestTime: 8000 }))
      .then(
        (result) => {
          if (live) setResult(result);
        },
        () => {
          if (live) setError(true);
        },
      );
    return () => {
      live = false;
    };
  }, [attempt]);
  return (
    <section className="settings-center-section">
      <div className="settings-heading-actions">
        <h3>Codex CLI</h3>
        <SettingsIconButton
          label="重新检测 Codex CLI"
          icon="refresh"
          disabled={changing || (!result && !error)}
          onClick={refreshDiagnostic}
        />
      </div>
      {!result && !error ? (
        <LoadingSkeleton scene="settings-row" label="正在检测 Codex CLI" />
      ) : error ? (
        <Notification type="error">无法获取桌面诊断，请重试。</Notification>
      ) : (
        <p role="status">
          {result?.status === "ready" ? `已检测到 Codex CLI ${result.version}` : result?.detail}
        </p>
      )}
      {result?.status === "unavailable" && result.missingInstallation && (
        <>
          <p>如需安装，请在已安装 Node.js 和 npm 的终端中运行：</p>
          <div className="settings-organization-actions">
            <code dir="ltr" style={{ userSelect: "text", overflowWrap: "anywhere" }}>
              {installCommand}
            </code>
            <SettingsIconButton
              icon="copy"
              label="复制 Codex CLI 安装命令"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(installCommand);
                  setCopyStatus("已复制安装命令。");
                } catch {
                  setCopyStatus("无法写入剪贴板，请手动复制上方命令。");
                }
              }}
            />
          </div>
          <p>
            运行 <code dir="ltr">codex --version</code> 确认安装后，重新检测。
          </p>
          <span role="status">{copyStatus}</span>
        </>
      )}
      {result?.selection && (
        <div className="settings-center-form-row">
          <span>
            <strong>CLI 可执行文件</strong>
            <span>
              {result.selection.locked
                ? "宿主指定的路径优先于自选路径和托管版本。"
                : result.selection.path
                  ? "当前使用自选路径。恢复默认后优先使用已安装的托管版本。"
                  : "默认使用已安装的托管版本，未安装时从 PATH 查找。"}
            </span>
          </span>
          <div className="settings-organization-actions">
            <SettingsIconButton
              icon="edit"
              label="选择 Codex CLI 可执行文件"
              disabled={changing || result.selection.locked}
              onClick={() => void choose("choose")}
            />
            {result.selection.path && (
              <SettingsIconButton
                icon="reset"
                label="恢复默认 CLI 路径"
                disabled={changing || result.selection.locked}
                onClick={() => void choose("reset")}
              />
            )}
          </div>
        </div>
      )}
      {pathError && <Notification type="error">{pathError}</Notification>}
      {result && (
        <dl className="settings-facts">
          <div>
            <dt>启动来源</dt>
            <dd>{result.source}</dd>
          </div>
          {result.path && (
            <div>
              <dt>启动路径</dt>
              <dd dir="ltr">{result.path}</dd>
            </div>
          )}
        </dl>
      )}
      <CliManagementSettings onSuccess={refreshDiagnostic} />
    </section>
  );
}
