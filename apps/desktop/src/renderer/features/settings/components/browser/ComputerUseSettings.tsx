import { Notification } from "@renderer/features/app/components/Notification";
import { computerApprovalCapabilityLabel } from "@codexbun/presentation/computerApproval";
import { useEffect, useRef, useState } from "react";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import type { ComputerTaskGrant, ComputerTaskGrants } from "@shared/computer/computerUse";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { ComputerStorageSettings } from "../storage/ComputerStorageSettings";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import { ChromeSettingsIcon } from "./ChromeSettingsIcon";
import "./computer-use-settings.css";

const capabilityNames = {
  ...computerApprovalCapabilityLabel,
  read: "读取文字与控件",
  navigate: "只读导航",
  page: "只读翻页",
};

function ControlIcon() {
  return (
    <svg className="computer-control-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M12 16.5v3m-4 0h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
function ScopedGrantSettings() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <section className="settings-center-section" aria-label="已记住的电脑任务授权">
      <div className="settings-heading-actions">
        <h3>已记住的权限</h3>
        <button
          type="button"
          className="settings-center-action"
          aria-haspopup="dialog"
          aria-label="管理电脑操控授权"
          ref={trigger}
          onClick={() => setOpen(true)}
        >
          管理
        </button>
      </div>
      {open && (
        <GrantDialog
          onDismiss={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      )}
    </section>
  );
}

function grantScope(row: ComputerTaskGrant) {
  if (row.kind === "session") return "单个聊天";
  if (row.kind === "app" || row.scope === "persistent") return "跨聊天";
  return row.scope === "session" ? "临时授权" : "单个聊天";
}

function GrantDialog({ onDismiss }: { onDismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const [report, setReport] = useState<ComputerTaskGrants>();
  const [attempt, reload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const [confirm, setConfirm] = useState<ComputerTaskGrants["rows"][number]>();
  const confirmation = useRef<HTMLDialogElement>(null);
  const confirmTrigger = useRef<HTMLButtonElement>(null);
  const cancelConfirmation = useRef<HTMLButtonElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.listComputerTaskGrants(undefined))
      .then(
        (result) => {
          if (live) setReport(result);
        },
        () => {
          if (live) setError("无法读取授权。");
        },
      );
    return () => {
      live = false;
    };
  }, [attempt]);
  async function revoke({ id, label }: ComputerTaskGrants["rows"][number]) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const rpc = await getDesktopRpc();
      const changed = await rpc.request.revokeComputerTaskGrant({ id });
      setReport((prior) => prior && { rows: prior.rows.filter((row) => row.id !== id) });
      setNotice(changed ? `已撤销「${label}」的电脑任务授权。` : "该授权已移除。");
    } catch {
      setError("撤销失败，请重试。");
    } finally {
      lock.current = false;
      setPending(false);
      refresh.current?.focus();
    }
  }
  useEffect(() => {
    if (!confirm) return;
    confirmation.current?.showModal?.();
    cancelConfirmation.current?.focus();
  }, [confirm]);
  function dismissConfirmation() {
    setConfirm(undefined);
    if (!lock.current) confirmTrigger.current?.focus();
  }
  async function promote() {
    if (lock.current || confirm?.kind !== "capability" || confirm.scope !== "chat") return;
    lock.current = true;
    setPending(true);
    setError("");
    setNotice("");
    const { id, label } = confirm;
    confirmation.current?.close?.();
    setConfirm(undefined);
    try {
      const rpc = await getDesktopRpc();
      const changed = await rpc.request.promoteComputerTaskGrant({ id });
      setReport(await rpc.request.listComputerTaskGrants(undefined));
      setNotice(changed ? "已为「" + label + "」记住跨聊天权限。" : "权限已撤销，或已长期记住。");
    } catch {
      setError("未能确认长期权限，请刷新后重试。");
    } finally {
      lock.current = false;
      setPending(false);
      refresh.current?.focus();
    }
  }
  return (
    <dialog
      className="computer-grants-dialog"
      ref={dialog}
      aria-label="电脑操控授权"
      onClose={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
    >
      <div className="settings-heading-actions">
        <h3>电脑操控授权</h3>
        <SettingsIconButton
          ref={refresh}
          label="刷新电脑任务授权"
          icon="refresh"
          aria-disabled={pending || (!report && !error)}
          onClick={() => {
            if (lock.current || (!report && !error)) return;
            setReport(undefined);
            setError("");
            setNotice("");
            reload((n) => n + 1);
          }}
        />
        <SettingsIconButton
          label="关闭授权管理"
          icon="close"
          onClick={() => dialog.current?.close()}
        />
      </div>
      <div className="computer-grants-list">
        {error && <Notification type="error">{error}</Notification>}
        {!report && !error && (
          <LoadingSkeleton scene="settings-list" label="正在读取电脑任务授权" />
        )}
        {report?.rows.length === 0 && <p className="computer-empty">暂无授权</p>}
        {report &&
          (["单个聊天", "临时授权", "跨聊天"] as const).map((scope) => {
            const rows = report.rows.filter((row) => grantScope(row) === scope);
            if (!rows.length) return null;
            return (
              <section key={scope} aria-label={scope}>
                <h4>{scope}</h4>
                {rows.map((row) => {
                  const label =
                    row.label === "此聊天" && row.threadId
                      ? `聊天 · ${row.threadId.slice(-8)}`
                      : row.label;
                  return (
                    <div key={row.id} className="settings-center-form-row">
                      <span>
                        <strong>
                          <bdi>{label}</bdi>
                        </strong>
                        {row.kind !== "review-delegation" && (
                          <span>
                            {row.kind === "capability"
                              ? capabilityNames[row.capability]
                              : "需重新授权"}
                          </span>
                        )}
                        {"recipientLabel" in row && row.recipientLabel && (
                          <span>
                            {row.kind === "review-delegation" ? "审核模型：" : "接收方："}
                            <bdi>{row.recipientLabel}</bdi>
                          </span>
                        )}
                        {row.workspacePath && row.threadId && (
                          <details className="computer-grant-details">
                            <summary>聊天详情</summary>
                            <div>
                              <bdi>{row.workspacePath}</bdi>
                            </div>
                            <div>
                              聊天 ID · <bdi>{row.threadId}</bdi>
                            </div>
                          </details>
                        )}
                      </span>
                      {row.kind === "capability" && row.scope === "chat" && (
                        <button
                          type="button"
                          className="settings-center-action"
                          disabled={pending}
                          aria-label={
                            "长期记住 " + row.label + " · " + capabilityNames[row.capability]
                          }
                          onClick={(event) => {
                            confirmTrigger.current = event.currentTarget;
                            setConfirm(row);
                          }}
                        >
                          长期记住
                        </button>
                      )}
                      <button
                        type="button"
                        className="settings-center-action computer-revoke"
                        disabled={pending}
                        aria-label={[`撤销 ${row.label}`, scope, row.threadId]
                          .filter(Boolean)
                          .join(" · ")}
                        onClick={() => void revoke(row)}
                      >
                        撤销
                      </button>
                    </div>
                  );
                })}
              </section>
            );
          })}
      </div>
      {pending ? (
        <LoadingSkeleton scene="control" label="正在更新权限" />
      ) : notice ? (
        <Notification type="success" duration={2500} onClose={() => setNotice("")}>
          {notice}
        </Notification>
      ) : null}
      {confirm?.kind === "capability" && (
        <dialog
          ref={confirmation}
          className="permission-detail"
          aria-label="长期记住电脑权限"
          onClose={dismissConfirmation}
        >
          <h2>长期记住电脑权限？</h2>
          <p>
            允许在其他聊天中明确选择 @Computer 后，对 <bdi>{confirm.label}</bdi> 使用「
            {capabilityNames[confirm.capability]}」。
            {confirm.recipientLabel && (
              <>
                接收方：<bdi>{confirm.recipientLabel}</bdi>。
              </>
            )}
          </p>
          <div className="permission-detail-actions">
            <button
              type="button"
              className="settings-center-action"
              ref={cancelConfirmation}
              onClick={() => {
                confirmation.current?.close?.();
                dismissConfirmation();
              }}
            >
              取消
            </button>
            <button type="button" className="settings-center-action" onClick={() => void promote()}>
              长期记住
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  );
}

function ScopedWindowSettings() {
  const [enabled, setEnabled] = useState<boolean>();
  const [attempt, retry] = useState(0);
  const [pending, setPending] = useState<"enable" | "disable">();
  const [error, setError] = useState("");
  const lock = useRef(false);
  useEffect(() => {
    let current = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getScopedComputerEnabled())
      .then(
        (value) => {
          if (current) setEnabled(value);
        },
        () => {
          if (current) setError("无法读取电脑任务设置。");
        },
      );
    return () => {
      current = false;
    };
  }, [attempt]);
  async function save(next: boolean) {
    if (lock.current || enabled === undefined) return;
    lock.current = true;
    setPending(next ? "enable" : "disable");
    try {
      const rpc = await getDesktopRpc();
      const confirmed = await rpc.request.setScopedComputerEnabled(
        { enabled: next },
        // Driver preparation has a three-minute host deadline.
        next ? { maxRequestTime: 190_000 } : undefined,
      );
      setEnabled(confirmed);
    } catch (cause) {
      setEnabled(undefined);
      const message = next ? "未能确认电脑任务已启用。" : "未能确认电脑任务已关闭。";
      const detail = cause instanceof Error ? cause.message : "";
      setError(message + (detail ? ` ${detail}` : "") + " 请重新读取设置。");
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }
  return (
    <div className="computer-control">
      <SettingsSwitchRow
        leading={<ControlIcon />}
        title="@Computer"
        description="允许主聊、侧聊和已配对的手机使用 @Computer。"
        checked={enabled === true}
        disabled={enabled === undefined || pending !== undefined}
        onChange={(next) => void save(next)}
      />
      {error ? (
        <>
          <Notification type="error">{error}</Notification>
          <button
            type="button"
            className="settings-center-action"
            onClick={() => {
              setError("");
              retry((n) => n + 1);
            }}
          >
            重新读取
          </button>
        </>
      ) : pending === "enable" ? (
        <p role="status">正在准备电脑操控…</p>
      ) : pending === "disable" || enabled === undefined ? (
        <LoadingSkeleton
          scene="settings-pair"
          label={pending === "disable" ? "正在关闭电脑任务" : "正在读取设置"}
        />
      ) : null}
    </div>
  );
}

function CurrentComputerTask() {
  const [current, setCurrent] = useState<{ id: string } | null>();
  const [message, setMessage] = useState("");
  const [stopFailed, setStopFailed] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [statusError, setStatusError] = useState(false);
  const lastStopped = useRef<string>(undefined);
  useEffect(() => {
    let live = true;
    let running = false;
    const refresh = async () => {
      if (!live || running) return;
      running = true;
      try {
        const rpc = await getDesktopRpc();
        const next = await rpc.request.getActiveComputerTask(undefined);
        if (live) {
          setStatusError(false);
          setCurrent(next?.id === lastStopped.current ? null : next);
        }
      } catch {
        if (live) {
          setStatusError(true);
          setCurrent(undefined);
        }
      } finally {
        running = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  async function stop() {
    if (!current || stopping) return;
    setStopping(true);
    setStopFailed(false);
    setMessage("");
    try {
      const rpc = await getDesktopRpc();
      const stopped = await rpc.request.stopActiveComputerTask(current);
      lastStopped.current = current.id;
      setCurrent((latest) => (latest?.id === current.id ? null : latest));
      setMessage(stopped ? "已请求停止电脑任务。" : "这项电脑任务已结束。");
    } catch {
      setStopFailed(true);
    } finally {
      setStopping(false);
    }
  }
  return (
    <section className="settings-center-section" aria-label="本次电脑任务">
      <h3>本次任务</h3>
      <div className="settings-center-form-row">
        <span className={current === null ? "computer-task-idle" : undefined}>
          {current
            ? "正在运行电脑任务"
            : current === null
              ? "暂无运行中的电脑任务"
              : statusError
                ? "无法确认电脑任务状态。"
                : "正在确认电脑任务状态…"}
        </span>
        {current && (
          <button
            type="button"
            className="settings-center-action"
            disabled={stopping}
            onClick={() => void stop()}
          >
            停止任务
          </button>
        )}
      </div>
      {message && <Notification>{message}</Notification>}
      {stopFailed && <Notification type="error">未能停止任务，请重试。</Notification>}
    </section>
  );
}

export function ComputerUseSettings({ openChromeSettings }: { openChromeSettings?: () => void }) {
  return (
    <div className="computer-settings">
      <section className="settings-center-section">
        <h3>控制</h3>
        {isDesktop && <ScopedWindowSettings />}
        {isDesktop && openChromeSettings && (
          <div className="settings-center-form-row chrome-entry-row">
            <span>
              <ChromeSettingsIcon />
              <strong>Google Chrome</strong>
              <span>通过 Chrome 扩展共享指定标签页。</span>
            </span>
            <button
              type="button"
              className="settings-center-action"
              aria-label="管理 Google Chrome"
              data-settings-chrome-manage
              onClick={openChromeSettings}
            >
              管理
            </button>
          </div>
        )}
      </section>
      {isDesktop && <CurrentComputerTask />}
      {isDesktop && <ScopedGrantSettings />}
      {isDesktop && <ComputerStorageSettings />}
    </div>
  );
}
