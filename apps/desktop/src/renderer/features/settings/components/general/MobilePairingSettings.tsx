import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useEffect, useId, useRef, useState } from "react";
import { httpsOrigin, isLanOrigin } from "@codexbun/mobile-protocol/pairing";
import type { DevicePermission, MobilePairingInvite } from "@codexbun/mobile-protocol/pairing";
import type {
  DesktopPairingState,
  MobileLanAction,
  QuickTunnelAction,
} from "@shared/app/mobilePairing";
import { getDesktopRpc, isDesktop } from "../../../../services/platform/electrobun.ts";
import { SettingsSelect } from "../controls/SettingsSelect";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import "./mobile-pairing-settings.css";

const unavailable: DesktopPairingState = {
  available: false,
  bound: false,
  enabled: false,
  persistent: false,
};

const deviceControls: [DevicePermission, string, string?][] = [
  ["readProjects", "读取全部登记项目", "关闭后暂停访问，保留绑定。"],
  ["otherModes", "允许选择请求批准或帮我批准"],
  ["allowFull", "允许完全访问模式"],
  ["approveRequests", "允许手机处理审批"],
  ["createProject", "创建项目"],
  ["createThread", "创建会话"],
];

const channels = {
  lan: {
    label: "局域网直连",
    description: "同一可信网络",
    icon: "M3 4h12v8H3zM9 12v4m-4 0h8M6 8h6",
  },
  quick: {
    label: "临时公网连接",
    description: "Cloudflare 临时地址",
    icon: "M5 14a3 3 0 0 1-.2-6 4.4 4.4 0 0 1 8.5-.5A3.3 3.3 0 0 1 13 14Z",
  },
  custom: {
    label: "自定义连接",
    description: "自有 HTTPS 地址",
    icon: "M9 2a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 0c-4 4-4 10 0 14M9 2c4 4 4 10 0 14M2 9h14",
  },
} as const;

type Channel = keyof typeof channels;

type RoutedInvite = MobilePairingInvite & { instanceId?: string; origin?: string; lan?: boolean };

function pairingPending({ awaitingApproval, awaitingPickup }: DesktopPairingState) {
  return !!(awaitingApproval || awaitingPickup);
}

function validInviteFor(invite: RoutedInvite | undefined, state: DesktopPairingState) {
  return invite &&
    state.available &&
    !pairingPending(state) &&
    invite.expiresAt > Date.now() &&
    invite.instanceId === state.instanceId &&
    invite.origin === state.origin &&
    invite.lan === state.lan
    ? invite
    : undefined;
}

function retryProbeSoon(status: string | undefined, temporary: boolean) {
  return (
    status === "websocketTimeout" ||
    (temporary && (status === "unreachable" || status === "websocketUnavailable"))
  );
}

function tunnelLabel(status: string, temporary: boolean) {
  switch (status) {
    case "reachable":
      return "HTTPS 入口已连到本机";
    case "cloudflare530":
      return "Cloudflare 入口异常（530），请检查隧道连接和域名配置";
    case "unreachable":
      return "本机暂时无法访问 HTTPS 入口";
    case "limited":
      return "HTTPS 入口返回限流（429）";
    case "unexpected":
      return "HTTPS 入口未返回本机配对服务标识";
    case "websocketTimeout":
      return "WebSocket 检测超时，尚未确认连接，5 秒后自动重试";
    case "websocketUnavailable":
      return temporary
        ? "临时隧道的 WebSocket 不可用，5 秒后自动重试；若持续失败，请检查 WebSocket 转发"
        : "HTTPS 已连到本机，但 WebSocket 不可用，请检查反代的 WebSocket 转发设置";
    default:
      return "无法识别入口检测结果";
  }
}

export function MobilePairingSettings() {
  const codeId = useId();
  const lanId = useId();
  const channelId = useId();
  const [viewedChannel, setViewedChannel] = useState<Channel>();
  const [lanAddress, setLanAddress] = useState("");
  const originId = useId();
  const originInput = useRef<HTMLInputElement>(null);
  const originEditButton = useRef<HTMLButtonElement>(null);
  const wasEditingOrigin = useRef(false);
  const [originDraft, setOriginDraft] = useState<string>();
  const [originError, setOriginError] = useState("");
  const [state, setState] = useState<DesktopPairingState>(unavailable);
  const [invite, setInvite] = useState<RoutedInvite>();
  const queuedInvite = useRef<RoutedInvite | undefined>(undefined);
  const [inviteNotice, setInviteNotice] = useState("");
  const [allowFull, setAllowFull] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(isDesktop);
  const actionLock = useRef(false);
  const nextProbe = useRef(0);
  const pollEpoch = useRef(0);
  const autoInvite = useRef(false);
  const quick = state.quickTunnel;
  const lan = state.lanControl;
  const lanReady = state.lan === true && isLanOrigin(state.origin);
  const lanMode = !!(lan?.active || state.lan);
  const runningChannel: Channel = lanMode ? "lan" : quick?.active ? "quick" : "custom";
  const temporaryActive = runningChannel !== "custom";
  const recommendLan =
    !!lan &&
    !temporaryActive &&
    !state.origin &&
    !state.bound &&
    state.canConfigureOrigin !== false;
  const offers = (Object.keys(channels) as Channel[]).filter((channel) =>
    channel === "lan"
      ? !!lan || lanReady
      : channel === "quick"
        ? !!quick
        : state.available || !!state.origin || state.canConfigureOrigin !== undefined,
  );
  const defaultChannel =
    lanMode || quick?.active ? runningChannel : recommendLan ? "lan" : "custom";
  const channel =
    viewedChannel && offers.includes(viewedChannel)
      ? viewedChannel
      : offers.includes(defaultChannel)
        ? defaultChannel
        : offers[0];
  const browsingOther = channel !== undefined && channel !== runningChannel;
  const runningLabel = channels[runningChannel].label;
  const selectedLan = lan?.addresses.includes(lanAddress) ? lanAddress : "";
  const locked = busy || refreshing || !!quick?.switching || !!lan?.switching;
  const remaining = Math.max(0, Math.ceil(((quick?.retryAt ?? 0) - Date.now()) / 1000));
  function markBusy(value: boolean) {
    if (value) pollEpoch.current++;
    else setRefreshVersion((version) => version + 1);
    actionLock.current = value;
    setBusy(value);
  }

  function applyActionState(next: DesktopPairingState) {
    setState(next);
    // Mutations can report an in-flight claim before polling sees it. Retire the
    // old QR now even if the next poll already reports the service idle again.
    setInvite((current) => validInviteFor(current, next));
    if (pairingPending(next)) setInviteNotice("");
  }
  const originChanged = originDraft !== undefined && originDraft !== (state.origin ?? "");
  const editingOrigin = originDraft !== undefined;
  const blocksCurrentPairing = !temporaryActive && !!state.canConfigureOrigin && originChanged;
  useEffect(() => {
    if (editingOrigin) originInput.current?.focus();
    else if (wasEditingOrigin.current) originEditButton.current?.focus();
    wasEditingOrigin.current = editingOrigin;
  }, [editingOrigin]);

  function cancelOriginEdit() {
    setOriginDraft(undefined);
    setOriginError("");
  }

  useEffect(() => {
    setAllowFull(false);
    setCode("");
  }, [state.origin, state.instanceId]);

  // Older separately managed services can pair without an instance probe.
  const canPair =
    state.available &&
    !blocksCurrentPairing &&
    (!state.canConfigureOrigin || !!state.origin) &&
    (lanMode ? lanReady : state.tunnel ? state.tunnel.status === "reachable" : !state.instanceId);
  const waitingForPhone = pairingPending(state);
  const canInvite = canPair && !waitingForPhone;
  const canConfirm =
    state.available &&
    !blocksCurrentPairing &&
    !state.awaitingPickup &&
    (state.awaitingApproval === true || (canPair && state.awaitingApproval === undefined));
  const canApprove = canConfirm && /^\d{6}$/.test(code);

  useEffect(() => {
    if (!isDesktop || busy) return;
    let canceled = false;
    const epoch = pollEpoch.current;
    const obsolete = () => canceled || epoch !== pollEpoch.current;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let next = unavailable;
      try {
        const rpc = await getDesktopRpc();
        if (obsolete()) return;
        const probe = Date.now() >= nextProbe.current;
        next = probe
          ? await rpc.request.refreshMobilePairingState()
          : await rpc.request.getMobilePairingState();
        if (obsolete()) return;
        const now = Date.now();
        const retrySoon = retryProbeSoon(next.tunnel?.status, !!next.quickTunnel?.active);
        if (next.lanControl?.active || next.lan) nextProbe.current = now + 30000;
        else if (!next.available || (next.origin && next.instanceId && !next.tunnel))
          nextProbe.current = 0;
        else if (probe) nextProbe.current = now + (retrySoon ? 5000 : 30000);
        else if (retrySoon) nextProbe.current = Math.min(nextProbe.current, now + 5000);
      } catch {
        if (obsolete()) return;
        nextProbe.current = 0; // The service may be starting.
      }
      if (obsolete()) return;
      setState(next);
      actionLock.current = false;
      setRefreshing(false);
      const waiting = pairingPending(next);
      const newInvite = queuedInvite.current;
      queuedInvite.current = undefined;
      // Consume the candidate on the first authoritative refresh after its
      // request. Once a claim is observed, later polls can never revive its QR.
      const verifiedNewInvite = validInviteFor(newInvite, next);
      setInvite((current) => (newInvite ? verifiedNewInvite : validInviteFor(current, next)));
      if (waiting || verifiedNewInvite) setInviteNotice("");
      else if (newInvite) setInviteNotice("二维码已不可用，请刷新状态后重试。");
      const pollMs =
        waiting || next.quickTunnel?.retryAt || (next.quickTunnel?.active && !next.available)
          ? 1000
          : 3000;
      const untilProbe = nextProbe.current - Date.now();
      timer = setTimeout(
        () => void refresh(),
        untilProbe > 0 ? Math.min(pollMs, untilProbe) : pollMs,
      );
    }
    void refresh();
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [busy, refreshVersion]);

  function refreshNow() {
    if (locked || actionLock.current || !isDesktop) return;
    nextProbe.current = 0;
    setMessage("");
    pollEpoch.current++;
    actionLock.current = true;
    setRefreshing(true);
    setRefreshVersion((version) => version + 1);
  }

  async function changeTunnel(action: QuickTunnelAction) {
    if (locked || actionLock.current || lanMode) return;
    markBusy(true);
    setMessage("");
    setInvite(undefined);
    setInviteNotice("");
    setCode("");
    autoInvite.current = false;
    try {
      await (await getDesktopRpc()).request.changeMobileQuickTunnel({ action });
      autoInvite.current = action !== "stop";
      nextProbe.current = 0;
      setState({
        ...unavailable,
        canConfigureOrigin: state.canConfigureOrigin,
        lanControl: lan,
        quickTunnel: { active: action !== "stop" },
      });
      if (action === "stop") setViewedChannel((view) => (view === "quick" ? undefined : view));
    } catch {
      setMessage("无法切换隧道，请刷新状态后重试。");
    } finally {
      markBusy(false);
    }
  }

  async function changeLan(action: MobileLanAction) {
    if (locked || actionLock.current || !lan) return;
    markBusy(true);
    setInvite(undefined);
    queuedInvite.current = undefined;
    setInviteNotice("");
    setCode("");
    setAllowFull(false);
    cancelOriginEdit();
    setLanAddress("");
    autoInvite.current = false;
    setState({
      ...unavailable,
      canConfigureOrigin: state.canConfigureOrigin,
      quickTunnel: quick,
      lanControl: { active: true, switching: true, addresses: [] },
    });
    setMessage(action.action === "start" ? "正在启动局域网配对…" : "正在停止局域网配对…");
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeMobileLan(action, { maxRequestTime: 25000 });
      setMessage(action.action === "stop" ? "已停止局域网配对，临时绑定失效。" : "");
      if (action.action === "stop") setViewedChannel((view) => (view === "lan" ? undefined : view));
    } catch {
      setMessage(
        action.action === "start"
          ? "未能启动局域网配对，请核对网卡地址与下方连接状态。"
          : "未能确认连接方式已恢复，请查看连接状态。",
      );
    } finally {
      nextProbe.current = 0;
      markBusy(false);
    }
  }

  useEffect(() => {
    if (quick && !quick.active) autoInvite.current = false;
    if (!autoInvite.current || !quick?.active || !canPair || locked) return;
    autoInvite.current = false;
    if (!state.bound && canInvite) void createInvite();
  }, [state, locked, canPair, canInvite, quick?.active]);

  async function saveOrigin() {
    if (
      locked ||
      actionLock.current ||
      !state.available ||
      !state.canConfigureOrigin ||
      temporaryActive ||
      waitingForPhone ||
      !originChanged
    )
      return;
    const origin = httpsOrigin(originDraft?.trim().replace(/\/$/u, ""));
    if (!origin) {
      setOriginError(
        "请输入 HTTPS 服务地址，例如 https://mobile.example.com，仅填写域名和可选端口。",
      );
      originInput.current?.focus();
      return;
    }
    if (origin === state.origin) {
      setOriginDraft(undefined);
      setOriginError("");
      return;
    }
    markBusy(true);
    setOriginError("");
    setMessage("");
    try {
      applyActionState({
        ...(await (await getDesktopRpc()).request.setMobilePairingOrigin({ origin })),
        quickTunnel: quick,
        lanControl: lan,
      });
      setOriginDraft(undefined);
      setInvite(undefined);
      setInviteNotice("");
      setCode("");
      setAllowFull(false);
      setMessage(
        state.bound ? "服务地址已保存。原手机绑定已失效，请重新扫码配对。" : "服务地址已保存。",
      );
      nextProbe.current = 0;
    } catch {
      setOriginError("无法保存服务地址，请确认本机配对服务已连接后重试。");
    } finally {
      markBusy(false);
    }
  }

  useEffect(() => {
    if (!invite) return;
    const timer = setTimeout(
      () => {
        setInvite(undefined);
        setInviteNotice("二维码已过期，可重新生成。");
      },
      Math.max(0, invite.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [invite]);

  async function copyAddress(address: string, label: string) {
    try {
      await navigator.clipboard.writeText(address);
      setMessage(`已复制${label}。`);
    } catch {
      setMessage(`复制失败，请手动复制${label}。`);
    }
  }

  async function createInvite() {
    if (locked || actionLock.current || !canInvite) return;
    markBusy(true);
    setInvite(undefined);
    setInviteNotice("正在生成二维码并核对配对状态…");
    setAllowFull(false);
    setCode("");
    setMessage("");
    try {
      const value = await (await getDesktopRpc()).request.createMobilePairingInvite();
      queuedInvite.current = {
        ...value,
        instanceId: state.instanceId,
        origin: state.origin,
        lan: state.lan,
      };
    } catch {
      setInviteNotice("二维码未生成，请查看配对进度或刷新后重试。");
    } finally {
      markBusy(false);
    }
  }

  async function approve() {
    if (locked || actionLock.current || !canApprove) return;
    markBusy(true);
    setMessage("");
    try {
      const result = await (
        await getDesktopRpc()
      ).request.approveMobilePairing({ code, ...(allowFull ? { allowFull: true } : {}) });
      setMessage(result.approved ? "已确认手机配对码。" : "配对码无效或已过期。");
      if (result.approved) {
        setAllowFull(false);
        setCode("");
        setInvite(undefined);
      }
    } catch {
      setMessage("无法提交配对码，请确认配对服务正在运行。");
    } finally {
      markBusy(false);
    }
  }

  async function changePersistent(persistent: boolean) {
    if (locked || actionLock.current || !state.available || lanMode) return;
    markBusy(true);
    try {
      applyActionState({
        ...(await (await getDesktopRpc()).request.setMobilePairingPersistent({ persistent })),
        quickTunnel: quick,
        lanControl: lan,
      });
      setMessage(persistent ? "已启用持久配对。" : "绑定仅在本次配对服务运行期间有效。");
    } catch {
      setMessage("无法保存持久配对设置。");
    } finally {
      markBusy(false);
    }
  }

  async function changePermission(permission: DevicePermission, enabled: boolean) {
    if (locked || actionLock.current || !state.bindingId) return;
    markBusy(true);
    try {
      applyActionState({
        ...(await (
          await getDesktopRpc()
        ).request.setMobileDevicePermission({ bindingId: state.bindingId, permission, enabled })),
        quickTunnel: quick,
        lanControl: lan,
      });
      setMessage("已更新当前手机的权限。");
    } catch {
      setMessage("更新失败，请刷新并核对当前绑定。");
    } finally {
      markBusy(false);
    }
  }

  async function revoke() {
    if (locked || actionLock.current || !state.bound) return;
    markBusy(true);
    try {
      await (await getDesktopRpc()).request.revokeMobilePairing();
      setInvite(undefined);
      setInviteNotice("");
      setCode("");
      setAllowFull(false);
      setMessage("已撤销手机配对。");
    } catch {
      setMessage("无法撤销手机配对。");
    } finally {
      markBusy(false);
    }
  }

  return (
    <section className="settings-center-section settings-mobile-pairing">
      <h3 id={channelId + "-label"}>连接方式</h3>
      {offers.length > 0 && (
        <fieldset
          className="settings-mobile-channel-options"
          aria-labelledby={channelId + "-label"}
        >
          {offers.map((option) => {
            const { label, description, icon } = channels[option];
            return (
              <label className="settings-mobile-channel-option" key={option}>
                <input
                  type="radio"
                  name={channelId}
                  aria-label={label}
                  aria-describedby={channelId + "-" + option}
                  checked={channel === option}
                  onChange={() => setViewedChannel(option)}
                />
                <svg
                  viewBox="0 0 18 18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  aria-hidden="true"
                >
                  <path d={icon} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>
                  <strong>{label}</strong>
                  <span id={channelId + "-" + option}>{description}</span>
                </span>
                {option === "lan" && recommendLan && <small>推荐</small>}
              </label>
            );
          })}
        </fieldset>
      )}
      {editingOrigin && browsingOther && !temporaryActive && (
        <p className="settings-center-status">请先返回自定义连接，保存或取消地址编辑。</p>
      )}
      {temporaryActive && browsingOther && (
        <div className="settings-center-form-row settings-mobile-active-channel">
          <span>
            <strong>请先停止{runningLabel}</strong>
            <span>停止会使临时绑定失效。</span>
          </span>
          <button
            type="button"
            className="settings-center-action"
            disabled={locked || (lanMode && !lan)}
            onClick={() => void (lanMode ? changeLan({ action: "stop" }) : changeTunnel("stop"))}
          >
            {lanMode ? "停止局域网配对" : "停止隧道"}
          </button>
        </div>
      )}
      {channel === "custom" &&
        !temporaryActive &&
        (editingOrigin ? (
          <form
            className="settings-pairing-field settings-mobile-origin"
            aria-labelledby={originId + "-label"}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                if (!busy) cancelOriginEdit();
              }
            }}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void saveOrigin();
            }}
          >
            <label htmlFor={originId} id={originId + "-label"}>
              <strong>自定义 HTTPS 地址</strong>
            </label>
            <p id={originId + "-hint"}>
              填写手机可访问且证书受信任的 HTTPS 地址，不含路径。
              {(state.origin || state.bound) && " 保存不同地址会使现有手机绑定失效，需重新扫码。"}
            </p>
            <div className="settings-pairing-controls">
              <input
                id={originId}
                ref={originInput}
                type="url"
                className="settings-path-input"
                placeholder="https://mobile.example.com"
                aria-invalid={!!originError}
                aria-describedby={
                  originId + "-hint" + (originError ? " " + originId + "-error" : "")
                }
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                disabled={!state.available || !state.canConfigureOrigin || busy}
                value={originDraft}
                onChange={(event) => {
                  setOriginDraft(event.currentTarget.value);
                  setOriginError("");
                  setMessage("");
                }}
              />

              <button
                type="submit"
                className="settings-center-action"
                disabled={locked || !state.canConfigureOrigin || waitingForPhone || !originChanged}
              >
                保存地址
              </button>
              <button
                type="button"
                className="settings-center-action"
                disabled={busy}
                onClick={cancelOriginEdit}
              >
                取消
              </button>
            </div>
            {originError && (
              <span className="settings-center-status" id={originId + "-error"} role="alert">
                {originError}
              </span>
            )}
          </form>
        ) : (
          <div className="settings-center-form-row settings-origin-summary">
            <span>
              <strong>自定义 HTTPS 地址</strong>
              <span>
                <bdi dir="ltr">
                  {state.origin || (state.available ? "尚未设置地址" : "暂不可用")}
                </bdi>
              </span>
            </span>
            {state.available && state.canConfigureOrigin && (
              <SettingsIconButton
                ref={originEditButton}
                disabled={locked}
                onClick={() => {
                  setOriginError("");
                  setMessage("");
                  setOriginDraft(state.origin ?? "");
                }}
                label={state.origin ? "编辑服务地址" : "设置地址"}
                icon="edit"
              />
            )}
          </div>
        ))}
      {channel === "custom" && !temporaryActive && (
        <details className="settings-mobile-channel-guide">
          <summary>如何配置 HTTPS 转发</summary>
          {state.available && (
            <div className="settings-center-form-row settings-origin-summary">
              <span>
                <strong>监听地址</strong>
                <span>
                  {state.localOrigin ? (
                    <bdi dir="ltr">{state.localOrigin}</bdi>
                  ) : (
                    "配对服务未提供监听地址，请查看服务配置。"
                  )}
                </span>
              </span>
              {state.localOrigin && (
                <SettingsIconButton
                  icon="copy"
                  label="复制监听地址"
                  disabled={locked}
                  onClick={() => void copyAddress(state.localOrigin!, "监听地址")}
                />
              )}
            </div>
          )}
          <p>将 HTTPS 和 WSS 请求转发到监听地址。请勿转发管理端口。</p>
        </details>
      )}
      {channel === "quick" && quick?.active && state.origin && (
        <div className="settings-center-form-row settings-origin-summary">
          <span>
            <strong>当前临时地址</strong>
            <span>
              <bdi dir="ltr">{state.origin}</bdi>
            </span>
          </span>
          <SettingsIconButton
            icon="copy"
            label="复制临时地址"
            onClick={() => void copyAddress(state.origin!, "临时地址")}
          />
        </div>
      )}
      {channel === "quick" && quick && !lanMode && (
        <div className="settings-center-form-row">
          <span>
            <strong>Cloudflare 临时隧道</strong>
            <span>
              {quick.missing
                ? "请安装 cloudflared 后重试。"
                : remaining
                  ? `${remaining} 秒后${quick.active ? "自动重试" : "可再次申请"}`
                  : quick.active
                    ? "重新申请或停止会断开临时绑定，停止后恢复固定地址。"
                    : state.bound && !state.persistent
                      ? "切换会断开当前非持久配对。"
                      : "需安装 cloudflared，无需域名。启动后通过临时公网地址配对，不覆盖固定配置。"}
            </span>
          </span>
          <div className="settings-pairing-controls">
            {quick.active && (
              <SettingsIconButton
                icon="refresh"
                label="重新申请临时地址并断开临时配对"
                disabled={
                  locked ||
                  waitingForPhone ||
                  (!state.available && !quick.missing) ||
                  (!!remaining && !quick.missing)
                }
                onClick={() => void changeTunnel("renew")}
              />
            )}
            <button
              type="button"
              className="settings-center-action"
              disabled={
                locked ||
                (!quick.active &&
                  (editingOrigin || waitingForPhone || !state.available || !!remaining))
              }
              onClick={() => void changeTunnel(quick.active ? "stop" : "start")}
            >
              {quick.active ? "停止隧道" : "启动临时隧道"}
            </button>
          </div>
        </div>
      )}
      {channel === "lan" && (lan || lanReady) && !quick?.active && (
        <div className="settings-center-form-row">
          <span>
            <strong>{lanMode ? "临时局域网连接" : "局域网配对"}</strong>
            <span>
              {lanMode ? "停止会使临时绑定失效。" : "仅限可信局域网，需使用新版 Android 应用。"}
            </span>
            {!lanMode && lan?.addresses.length === 0 && (
              <span>未找到可用的私网 IPv4。确认电脑已连接局域网后，刷新连接状态。</span>
            )}
            {!lanMode && state.bound && !state.persistent && (
              <span>切换会断开当前非持久配对。</span>
            )}
          </span>
          <div className="settings-pairing-controls">
            {!lanMode && (
              <>
                <label htmlFor={lanId}>本机私网 IPv4</label>
                <SettingsSelect
                  id={lanId}
                  value={selectedLan}
                  disabled={locked || !state.available || !lan?.addresses.length}
                  onChange={(event) => setLanAddress(event.currentTarget.value)}
                  options={[
                    { value: "", label: lan?.addresses.length ? "选择网卡地址" : "未找到私网地址" },
                    ...(lan?.addresses ?? []).map((address) => ({
                      value: address,
                      label: address,
                    })),
                  ]}
                />
              </>
            )}
            {lan && (
              <button
                type="button"
                className="settings-center-action"
                disabled={
                  locked ||
                  (!lanMode &&
                    (editingOrigin || waitingForPhone || !selectedLan || !state.available))
                }
                onClick={() =>
                  void changeLan(
                    lanMode ? { action: "stop" } : { action: "start", address: selectedLan },
                  )
                }
              >
                {lanMode ? "停止局域网配对" : "启动局域网配对"}
              </button>
            )}
          </div>
        </div>
      )}
      {channel === "lan" && (lan || lanReady) && !quick?.active && (
        <details className="settings-mobile-channel-guide">
          <summary>局域网配对须知</summary>
          <p>连接最长 12 小时；停止或退出应用后，临时绑定失效。隐藏到托盘不会停止。</p>
        </details>
      )}
      <div className="settings-mobile-section-heading">
        <h3>连接状态</h3>
        {browsingOther && (state.available || temporaryActive) && (
          <span className="settings-mobile-secondary">当前连接：{runningLabel}</span>
        )}
      </div>
      <div className="settings-center-form-row">
        <span>
          <strong>{lanMode ? "局域网 HTTPS 地址" : "HTTPS 入口"}</strong>
          <span role="status">
            {lanReady ? (
              <bdi dir="ltr">{state.origin}</bdi>
            ) : lanMode ? (
              "等待确认局域网配对服务"
            ) : state.tunnel ? (
              tunnelLabel(state.tunnel.status, !!quick?.active)
            ) : refreshing ? (
              <LoadingSkeleton scene="label" label="正在检测 HTTPS 入口" />
            ) : !state.available ? (
              "等待配对服务就绪"
            ) : state.canConfigureOrigin && !state.origin ? (
              "请先配置服务地址"
            ) : state.canConfigureOrigin === false && !state.origin ? (
              "正在重新连接隧道…"
            ) : state.instanceId ? (
              "等待检测 HTTPS 入口"
            ) : (
              "当前配对服务版本不支持入口检测"
            )}
          </span>
        </span>
        <SettingsIconButton
          disabled={!isDesktop || locked}
          onClick={refreshNow}
          label={refreshing ? "刷新中…" : "刷新状态"}
          icon="refresh"
        />
      </div>
      <dl className="settings-mobile-connection-facts">
        <div>
          <dt>配对服务</dt>
          <dd aria-live="polite">
            {state.available
              ? "已连接"
              : (state.detail ??
                (refreshing ? (
                  <LoadingSkeleton scene="label" label="正在读取配对服务状态" />
                ) : (
                  "未连接"
                )))}
          </dd>
        </div>
        <div>
          <dt>手机绑定</dt>
          <dd aria-live="polite">
            {!state.available
              ? "暂时无法确认"
              : !state.bound
                ? "手机未绑定"
                : state.enabled
                  ? "手机已绑定，项目访问已启用"
                  : "手机已绑定，项目访问已暂停"}
          </dd>
        </div>
      </dl>
      {(state.host || state.tunnel) && (
        <details className="settings-mobile-channel-guide">
          <summary>连接诊断</summary>
          <dl>
            {state.host && (
              <div>
                <dt>本机</dt>
                <dd>{state.host}</dd>
              </div>
            )}
            {state.tunnel && (
              <div>
                <dt>上次 HTTPS 检测</dt>
                <dd>{new Date(state.tunnel.checkedAt).toLocaleTimeString()}</dd>
              </div>
            )}
          </dl>
        </details>
      )}
      <div className="settings-mobile-section-heading settings-mobile-pairing-actions">
        <h3>绑定手机</h3>
        <button
          type="button"
          className="settings-center-action settings-mobile-primary"
          disabled={!canInvite || locked}
          onClick={() => void createInvite()}
        >
          生成二维码
        </button>
      </div>
      {waitingForPhone && (
        <p className="settings-center-status" role="status">
          {state.awaitingPickup ? "已确认，等待手机领取凭据" : "手机已扫码，等待输入配对码"}
        </p>
      )}
      {invite && canInvite && (
        <div className="settings-mobile-pairing-qr">
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(invite.svg)}`}
            alt="手机配对二维码"
          />
          <p className="settings-center-status">请用手机扫码。二维码两分钟内有效。</p>
        </div>
      )}
      {inviteNotice && !waitingForPhone && (
        <p className="settings-center-status" role="status">
          {inviteNotice}
        </p>
      )}
      <SettingsSwitchRow
        title="允许手机选择完全访问"
        description="仅影响新绑定，默认只读。"
        checked={allowFull}
        disabled={(!canInvite && !canConfirm) || locked}
        onChange={setAllowFull}
      />
      <form
        className="settings-pairing-field"
        aria-labelledby={codeId + "-label"}
        onSubmit={(event) => {
          event.preventDefault();
          void approve();
        }}
      >
        <label htmlFor={codeId} id={codeId + "-label"}>
          <strong>手机配对码</strong>
        </label>
        <div className="settings-pairing-controls">
          <input
            id={codeId}
            className="settings-pairing-digits"
            type="text"
            placeholder="––––––"
            disabled={(!canInvite && !canConfirm) || locked}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            pattern="[0-9]{6}"
            value={code}
            onChange={(event) => setCode(event.currentTarget.value.replace(/\D/g, "").slice(0, 6))}
          />
          <button
            type="submit"
            className="settings-center-action settings-mobile-primary"
            disabled={!canApprove || locked}
          >
            确认配对
          </button>
        </div>
      </form>
      {((state.permissions && state.bindingId) ||
        (state.available && !quick?.active && !lanMode) ||
        state.bound) && (
        <details className="settings-mobile-channel-guide settings-mobile-management">
          <summary>权限与绑定管理</summary>
          {state.permissions && state.bindingId && (
            <>
              <h3>已配对手机权限</h3>
              {deviceControls.map(([key, title, description]) => (
                <SettingsSwitchRow
                  key={key}
                  title={title}
                  description={description}
                  checked={!!state.permissions?.[key]}
                  disabled={locked || (key !== "readProjects" && !state.enabled)}
                  onChange={(value) => void changePermission(key, value)}
                />
              ))}
            </>
          )}
          {((state.available && !quick?.active && !lanMode) || state.bound) && <h3>绑定管理</h3>}
          {state.available && !quick?.active && !lanMode && (
            <SettingsSwitchRow
              title="持久配对"
              description="服务重启后保留绑定，地址变更需重新扫码。"
              checked={state.persistent}
              disabled={locked}
              onChange={(value) => void changePersistent(value)}
            />
          )}
          {state.bound && (
            <div className="settings-center-form-row">
              <span>
                <strong>撤销当前手机</strong>
              </span>
              <button
                type="button"
                className="settings-center-action"
                disabled={locked}
                onClick={() => void revoke()}
              >
                撤销配对
              </button>
            </div>
          )}
        </details>
      )}
      {message && (
        <p className="settings-center-status" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
