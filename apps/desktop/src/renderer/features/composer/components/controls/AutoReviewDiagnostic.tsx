import { useRef, useState } from "react";
import type { AutoReviewPrerequisites } from "@shared/settings/autoReviewPrerequisites";
import { diagnoseAutoReviewPrerequisites } from "@renderer/services/permissions/autoReviewDiagnostic";

const reasonCopy = {
  "unsupported-platform": "此检查仅支持 Windows。",
  "unsupported-engine-version": "此检查仅支持 Codex CLI 0.172.0。",
  "timed-out": "检查超时，可手动重试。",
  unknown: "未能读取 Codex CLI 的沙箱状态。",
  "sandbox-not-elevated": "当前 Windows 沙箱未使用提升权限的后端。",
  notConfigured: "当前 Windows 沙箱尚未配置完成。",
  updateRequired: "Codex CLI 报告 Windows 沙箱需要更新，实际执行边界仍未验证。",
  "execution-boundary-unverified": "Windows 沙箱报告已就绪，但尚未验证命令和工具的实际执行边界。",
} satisfies Record<AutoReviewPrerequisites["reason"], string>;

export function AutoReviewDiagnostic({ workspacePath }: { workspacePath: string }) {
  const inFlight = useRef(false);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  async function check() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setStatus("正在检查 Windows 沙箱状态…");
    try {
      const { reason } = await diagnoseAutoReviewPrerequisites(workspacePath);
      const message = Object.hasOwn(reasonCopy, reason) ? reasonCopy[reason] : reasonCopy.unknown;
      setStatus(message);
    } catch {
      setStatus("无法读取当前项目的 Windows 沙箱状态。");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <div className="auto-review-diagnostic">
      <button type="button" aria-disabled={pending} onClick={() => void check()}>
        检查 Windows 沙箱状态
      </button>
      <p>检查当前桌面使用的 Codex CLI 和 Windows 沙箱状态。</p>
      <p role="status">{status}</p>
    </div>
  );
}
