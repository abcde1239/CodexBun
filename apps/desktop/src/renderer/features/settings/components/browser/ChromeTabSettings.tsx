import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import type { ChromeTabCommand, ChromeTabStatus } from "@shared/computer/chromeTab";

const idle: ChromeTabStatus = { state: "idle" };
const debugging = "远程调试设置不会自动恢复。";
const consent = `连接时，cua-driver 可能开启 Chrome 远程调试，并将 Chrome 切到前台。Chrome 可能要求你确认。驱动能读取这个窗口中所有标签页的标题和网址。断开后，标签页会保留，${debugging}`;
const tabConsent =
  "连接时、刷新状态和执行获准的查询时，cua-driver 会在本机读取此标签页的网页文字和控件来核对网站。如果标签页已换站，驱动也可能先读到新网页，再断开连接。CodexBun 不截图、不保存或转发网页快照。只有网站仍匹配时，才按审批规则向模型提供网站来源和标题。";
const failures = {
  status: "无法确认连接状态，请重试。",
  refresh: "无法确认共享状态，请重试。",
  discover: "无法列出 Chrome 窗口，请重试。",
  attach: `无法确认所选窗口或未获得 Chrome 的连接许可。${debugging}`,
  share: `无法确认所选标签页，连接已断开。${debugging}`,
  disconnect: `无法确认共享是否已断开，请重试。${debugging}`,
};
const progress = {
  status: "正在确认连接状态…",
  refresh: "正在核对共享标签页…",
  discover: "正在查找 Chrome 窗口…",
  attach: "正在连接，请留意 Chrome 的确认提示。",
  share: "正在确认所选标签页…",
  disconnect: "正在断开…",
};

type Action = ChromeTabCommand["action"];

const requestTimeout: Record<Action, number> = {
  status: 5_000,
  refresh: 25_000,
  discover: 190_000,
  attach: 190_000,
  share: 25_000,
  disconnect: 5_000,
};

function requestChromeTab(command: ChromeTabCommand) {
  return getDesktopRpc().then((rpc) =>
    rpc.request.manageChromeTab(command, { maxRequestTime: requestTimeout[command.action] }),
  );
}

function confirmDisconnected(status: ChromeTabStatus) {
  if (status.state !== "idle" && status.state !== "disabled" && status.state !== "unsupported")
    throw new Error(failures.disconnect);
}

export function ChromeTabSettings() {
  const title = useId();
  const description = useId();
  const notice = useId();
  const group = useId();
  const [status, setStatus] = useState<ChromeTabStatus | undefined>(
    isDesktop ? undefined : { state: "unsupported" },
  );
  const [pending, setPending] = useState<Action>();
  const [selected, setSelected] = useState<string>();
  const [disconnectUnconfirmed, setDisconnectUnconfirmed] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const generation = useRef(0);
  const operation = useRef<Action>(undefined);
  const ownsSetup = useRef(false);
  const touchedDebugging = useRef(false);
  const primary = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const firstOption = useRef<HTMLInputElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const refreshConnection = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef<boolean | "refresh">(false);

  const state = status?.state;
  const choosing = state === "windows" || state === "tabs";
  const canCancel =
    pending !== "disconnect" &&
    (choosing || pending === "discover" || pending === "attach" || pending === "share");

  useLayoutEffect(() => {
    const move = moveFocus.current;
    if (!move) return;
    moveFocus.current = false;
    const target = pending
      ? cancel.current
      : choosing
        ? (firstOption.current ?? refresh.current)
        : ((move === "refresh" ? refreshConnection.current : null) ?? primary.current);
    target?.focus({ preventScroll: true });
  }, [choosing, pending, status]);

  useEffect(() => {
    if (!isDesktop) return;
    const epoch = ++generation.current;
    void requestChromeTab({ action: "status" }).then(
      (next) => {
        if (epoch === generation.current) setStatus(next);
      },
      () => {
        if (epoch === generation.current) setFeedback({ text: failures.status, error: true });
      },
    );
    return () => {
      ++generation.current;
      if (ownsSetup.current) {
        ownsSetup.current = false;
        void requestChromeTab({ action: "disconnect" }).catch(() => {});
      }
    };
  }, []);

  async function perform(command: ChromeTabCommand) {
    const { action } = command;
    const checkingConnection = action === "refresh" && state === "connected";
    if (operation.current && (action !== "disconnect" || operation.current === "disconnect"))
      return;
    const epoch = ++generation.current;
    operation.current = action;
    if (action === "discover") {
      ownsSetup.current = true;
      touchedDebugging.current = false;
    }
    if (action === "attach") touchedDebugging.current = true;
    if (action === "disconnect") {
      ownsSetup.current = true;
      if (state === "connected" || state === "tabs") touchedDebugging.current = true;
    }
    setPending(action);
    if (action !== "attach" && action !== "share") setSelected(undefined);
    setFeedback(undefined);
    moveFocus.current = action !== "disconnect";
    try {
      const rpc = await getDesktopRpc();
      if (epoch !== generation.current) return;
      const next = await rpc.request.manageChromeTab(command, {
        maxRequestTime: requestTimeout[command.action],
      });
      if (epoch !== generation.current) return;
      if (action === "disconnect") confirmDisconnected(next);
      ownsSetup.current = next.state === "windows" || next.state === "tabs";
      setSelected(undefined);
      setStatus(next);
      if (action === "disconnect") setDisconnectUnconfirmed(false);
      if (checkingConnection) {
        setFeedback({
          text:
            next.state === "connected"
              ? "已核对共享标签页。"
              : `无法确认原标签页，连接已断开。${debugging}`,
        });
      } else if (action === "disconnect" && touchedDebugging.current) {
        setFeedback({ text: `已断开，标签页仍保留。${debugging}` });
      } else if (next.state === "idle" && (action === "attach" || action === "share")) {
        setFeedback({ text: failures[action], error: true });
      }
    } catch {
      if (epoch !== generation.current) return;
      if (action === "discover" || action === "attach" || action === "share") {
        // A failed reply can leave an uncommitted driver session behind.
        ownsSetup.current = true;
        await requestChromeTab({ action: "disconnect" })
          .then((status) => {
            if (epoch !== generation.current) return;
            confirmDisconnected(status);
            ownsSetup.current = false;
          })
          .catch(() => {});
        if (epoch !== generation.current) return;
      }
      const unconfirmed = action === "disconnect" || checkingConnection || ownsSetup.current;
      if (unconfirmed) setDisconnectUnconfirmed(true);
      if (action !== "status") setStatus(idle);
      setFeedback({
        text: unconfirmed ? failures.disconnect : failures[action],
        error: true,
      });
    } finally {
      if (epoch === generation.current) {
        operation.current = undefined;
        moveFocus.current = checkingConnection ? "refresh" : true;
        setPending(undefined);
      }
    }
  }

  const choices = status?.choices ?? [];
  const stageTitle = state === "windows" ? "选择 Chrome 窗口" : "选择网站标签页";
  const help =
    state === "disabled"
      ? "请先在「设置中心 → 电脑操控」中启用本机驱动。"
      : state === "unsupported"
        ? "日常 Chrome 连接仅在受支持的 Windows 桌面上可用。"
        : state === "connected" && pending !== "disconnect"
          ? "仅共享网站来源和标题。每次查询都会在本机读取网页核对，发现换站后断开。"
          : "连接已打开的 Chrome 窗口。获准后可查询所选标签页的标题和网站来源。";
  const connected = state === "connected" && pending !== "disconnect" && !disconnectUnconfirmed;
  return (
    <div
      className="chrome-tab-settings"
      role="group"
      aria-labelledby={title}
      onKeyDown={(event) => {
        if (
          canCancel &&
          event.key === "Escape" &&
          !event.repeat &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          void perform({ action: "disconnect" });
        }
      }}
    >
      <div className="settings-center-form-row">
        <span>
          <strong id={title}>通过驱动连接 Chrome 窗口</strong>
          {connected && (
            <span role="status">
              已连接 · <bdi>{status?.origin}</bdi>
            </span>
          )}
          <span id={description}>{help}</span>
        </span>
        {!choosing && (state === "idle" || state === "connected" || (!status && feedback)) && (
          <button
            ref={primary}
            className="settings-center-action"
            type="button"
            disabled={!!pending}
            aria-describedby={description}
            onClick={() =>
              void perform({
                action:
                  disconnectUnconfirmed || state === "connected"
                    ? "disconnect"
                    : !status
                      ? "status"
                      : "discover",
              })
            }
          >
            {disconnectUnconfirmed
              ? "重试断开"
              : !status
                ? "重试"
                : state === "connected"
                  ? "断开"
                  : feedback?.error
                    ? "重新选择窗口"
                    : "选择窗口"}
          </button>
        )}
      </div>
      {connected && (
        <button
          ref={refreshConnection}
          className="settings-center-action chrome-tab-status-refresh"
          type="button"
          disabled={!!pending}
          aria-describedby={description}
          onClick={() => void perform({ action: "refresh" })}
        >
          刷新状态
        </button>
      )}
      {pending && <p role="status">{progress[pending]}</p>}
      {!status && !pending && !feedback && <p role="status">{progress.status}</p>}
      {feedback && (
        <Notification type={feedback.error ? "error" : "info"}>{feedback.text}</Notification>
      )}
      {choosing && pending !== "disconnect" && (
        <fieldset className="chrome-tab-choices" disabled={!!pending}>
          <legend>{stageTitle}</legend>
          {choices.length === 0 ? (
            <p>
              {state === "windows"
                ? "请先打开日常使用的 Chrome 窗口。"
                : "此窗口中没有可连接的网页。请打开网站后刷新。"}
            </p>
          ) : (
            choices.map((choice, index) => (
              <label key={choice.id} className="chrome-tab-choice">
                <input
                  ref={index === 0 ? firstOption : undefined}
                  type="radio"
                  name={group}
                  checked={selected === choice.id}
                  onChange={() => setSelected(choice.id)}
                />
                <bdi>
                  {choice.label}
                  {state === "tabs" &&
                    choices.some(
                      (other) => other.id !== choice.id && other.label === choice.label,
                    ) &&
                    `（标签页 ${index + 1}）`}
                </bdi>
              </label>
            ))
          )}
          <p id={notice}>{state === "windows" ? consent : tabConsent}</p>
        </fieldset>
      )}
      {canCancel && (
        <div className="settings-organization-actions chrome-tab-actions">
          <button
            ref={cancel}
            className="settings-center-action"
            type="button"
            onClick={() => void perform({ action: "disconnect" })}
          >
            取消
          </button>
          {choosing &&
            (choices.length === 0 ? (
              <button
                ref={refresh}
                className="settings-center-action"
                type="button"
                disabled={!!pending}
                onClick={() =>
                  void perform({ action: state === "windows" ? "discover" : "refresh" })
                }
              >
                刷新
              </button>
            ) : (
              <button
                className="settings-center-action"
                type="button"
                disabled={!!pending || selected === undefined}
                aria-describedby={notice}
                onClick={() => {
                  if (selected !== undefined)
                    void perform(
                      state === "windows"
                        ? { action: "attach", id: selected }
                        : { action: "share", id: selected, localReadConsent: true },
                    );
                }}
              >
                {state === "windows" ? "连接此窗口" : "同意本机读取并连接"}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
