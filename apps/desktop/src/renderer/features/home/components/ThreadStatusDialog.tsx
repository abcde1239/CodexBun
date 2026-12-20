import { locale } from "@codexbun/presentation/locale";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { AccountQuota } from "@shared/app/usageStats";
import type { ModelDisplay } from "@shared/composer/composerModel";
import type { TurnContextUsage } from "@shared/conversation/conversation";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import "./thread-status-dialog.css";

// Use the labels from ComposerModelControls; unknown provider labels stay unchanged.
const effortLabels: Readonly<Record<string, string>> = {
  none: "无",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "Ultra",
};

const tokenCount = new Intl.NumberFormat(locale);
const resetTime = new Intl.DateTimeFormat(locale, {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function windowLabel(minutes: number | undefined, index: number) {
  if (minutes === undefined) return `额度 ${index + 1}`;
  if (minutes % 10080 === 0) return `${minutes / 10080} 周`;
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  return minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}

export function ThreadStatusDialog({
  workspacePath,
  threadId,
  model,
  contextUsage,
  onClose,
}: {
  workspacePath: string;
  threadId: string | null;
  model?: ModelDisplay;
  contextUsage?: TurnContextUsage;
  onClose: () => void;
}) {
  const title = useId();
  const quotaTitle = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const pending = useRef<symbol | undefined>(undefined);
  const [quota, setQuota] = useState<AccountQuota | "loading">();
  const loading = quota === "loading";
  const result = quota === "loading" ? undefined : quota;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      pending.current = undefined;
      if (node.open) node.close();
    };
  }, []);

  function dismiss() {
    pending.current = undefined;
    dialog.current?.close();
    onClose();
  }

  async function lookup() {
    if (pending.current || !dialog.current?.open) return;
    const attempt = Symbol();
    pending.current = attempt;
    setQuota("loading");
    try {
      const { request } = await getDesktopRpc();
      if (pending.current !== attempt) return;
      const next = await request.getAccountQuota({ workspacePath }, { maxRequestTime: 20000 });
      if (pending.current === attempt) setQuota(next);
    } catch {
      if (pending.current === attempt) setQuota({ status: "unavailable" });
    } finally {
      if (pending.current === attempt) pending.current = undefined;
    }
  }

  const quotaMessage =
    result?.status === "signed-out"
      ? "登录 ChatGPT 后查看额度"
      : result?.status === "unsupported"
        ? "当前供应商或账户不支持额度查询"
        : result?.status === "unavailable"
          ? "暂时无法读取账户额度"
          : undefined;

  return (
    <dialog
      ref={dialog}
      className="external-web-link-dialog thread-status-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <h1 id={title} className="thread-status-title">
        会话状态
      </h1>
      {threadId ? (
        <dl className="thread-status-details">
          <div>
            <dt>会话 ID</dt>
            <dd>
              <bdi className="thread-status-id" style={{ userSelect: "text" }}>
                {threadId}
              </bdi>
            </dd>
          </div>
          {model && (
            <div>
              <dt>最近使用的模型</dt>
              <dd>
                <bdi>{model.model}</bdi>
              </dd>
            </div>
          )}
          {model?.effort && (
            <div>
              <dt>推理强度</dt>
              <dd>
                <bdi>
                  {Object.hasOwn(effortLabels, model.effort)
                    ? effortLabels[model.effort]
                    : model.effort}
                </bdi>
              </dd>
            </div>
          )}
          {contextUsage && (
            <div>
              <dt>最近一次上下文用量</dt>
              <dd className="thread-status-count">
                {tokenCount.format(contextUsage.used)}
                <span className="thread-status-context-capacity">
                  {" / "}
                  {tokenCount.format(contextUsage.window)} Token
                </span>
              </dd>
            </div>
          )}
        </dl>
      ) : (
        <p>尚未创建会话。</p>
      )}
      <section aria-labelledby={quotaTitle} className="thread-status-quota">
        <div className="thread-status-quota-heading">
          <div className="thread-status-quota-title">
            <h2 id={quotaTitle}>账户额度</h2>
            {result?.status === "ready" && result.plan && (
              <bdi className="thread-status-plan">{result.plan.replaceAll("_", " ")}</bdi>
            )}
          </div>
          <button type="button" aria-disabled={loading} onClick={() => void lookup()}>
            {result?.status === "unavailable" ? "重试" : result ? "刷新额度" : "查询额度"}
          </button>
        </div>
        <div role="status">
          {quotaMessage && <p className="thread-status-quota-message">{quotaMessage}</p>}
          {loading && <span className="thread-status-sr-only">正在查询账户额度…</span>}
          {result?.status === "ready" && (
            <span className="thread-status-sr-only">账户额度已更新</span>
          )}
        </div>
        {loading && <div className="thread-status-skeleton" aria-hidden="true" />}
        {result?.status === "ready" && (
          <ul className="thread-status-quota-results">
            {result.windows.map(({ remaining, minutes, resetsAt }, i) => {
              const label = windowLabel(minutes, i);
              return (
                <li key={i} className="thread-status-quota-window">
                  <span className="thread-status-window-label">{label}</span>
                  <strong className="thread-status-count">{remaining}%</strong>
                  <progress aria-label={`${label}剩余额度`} value={remaining} max={100} />
                  {resetsAt !== undefined && (
                    <time dateTime={new Date(resetsAt).toISOString()}>
                      {resetTime.format(resetsAt)} 重置
                    </time>
                  )}
                </li>
              );
            })}
            {result.credits !== undefined && (
              <li className="thread-status-quota-balance">
                <span>可用积分</span>
                <strong className="thread-status-count">{result.credits}</strong>
              </li>
            )}
            {result.blocked && <li>当前账户已受用量限制</li>}
          </ul>
        )}
      </section>
      <div className="external-web-link-actions">
        <button ref={closeButton} type="button" onClick={dismiss}>
          关闭
        </button>
      </div>
    </dialog>
  );
}
