import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useEffect, useId, useRef, useState } from "react";
import { httpsOrigin } from "@codexbun/mobile-protocol/pairing";
import type { DevicePermission, MobilePairingInvite } from "@codexbun/mobile-protocol/pairing";
import type { DesktopPairingState, QuickTunnelAction } from "@shared/app/mobilePairing";
import { getDesktopRpc, isDesktop } from "../../../../services/platform/electrobun.ts";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";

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

export function MobilePairingSettings() {
  const codeId = useId();
  const originId = useId();
  const originInput = useRef<HTMLInputElement>(null);
  const originEditButton = useRef<HTMLButtonElement>(null);
  const wasEditingOrigin = useRef(false);
  const [originDraft, setOriginDraft] = useState<string>();
  const [originError, setOriginError] = useState("");
  const [state, setState] = useState<DesktopPairingState>(unavailable);
  const [invite, setInvite] = useState<
    MobilePairingInvite & { instanceId?: string; origin?: string }
  >();
  const [allowFull, setAllowFull] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(isDesktop);
  const actionLock = useRef(false);
  const nextProbe = useRef(0);
  const autoInvite = useRef(false);
  const quick = state.quickTunnel;
  const locked = busy || refreshing || !!quick?.switching;
  const remaining = Math.max(0, Math.ceil(((quick?.retryAt ?? 0) - Date.now()) / 1000));
  function markBusy(value: boolean) {
    actionLock.current = value;
    setBusy(value);
  }
  // Older separately managed services can pair, but cannot report a tunnel measurement.
  const originChanged = originDraft !== undefined && originDraft !== (state.origin ?? "");
  const editingOrigin = originDraft !== undefined;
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

  const canPair =
    state.available &&
    !originChanged &&
    (!state.canConfigureOrigin || !!state.origin) &&
    (!state.instanceId || state.tunnel?.status === "reachable");
  const canConfirm =
    state.available &&
    !originChanged &&
    (state.awaitingApproval === true || (canPair && state.awaitingApproval === undefined));
  const canApprove = canConfirm && /^\d{6}$/.test(code);

  useEffect(() => {
    if (!isDesktop || busy) return;
    let canceled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      let next = unavailable;
      try {
        const rpc = await getDesktopRpc();
        const probe = Date.now() >= nextProbe.current;
        next = probe
          ? await rpc.request.refreshMobilePairingState()
          : await rpc.request.getMobilePairingState();
        if (canceled) return;
        if (!next.available || (next.origin && next.instanceId && !next.tunnel))
          nextProbe.current = 0;
        else if (probe)
          nextProbe.current =
            Date.now() +
            (next.quickTunnel?.active && next.tunnel?.status === "unreachable" ? 5000 : 30000);
      } catch {
        /* Service may be starting. */
      }
      if (canceled) return;
      setState(next);
      if (next.available && !next.canConfigureOrigin) cancelOriginEdit();
      actionLock.current = false;
      setRefreshing(false);
      setInvite((current) =>
        current &&
        next.available &&
        current.instanceId === next.instanceId &&
        current.origin === next.origin
          ? current
          : undefined,
      );
      timer = setTimeout(
        () => void refresh(),
        next.awaitingPickup ||
          next.quickTunnel?.retryAt ||
          (next.quickTunnel?.active && !next.available)
          ? 1000
          : 3000,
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
    actionLock.current = true;
    setRefreshing(true);
    setRefreshVersion((version) => version + 1);
  }

  async function changeTunnel(action: QuickTunnelAction) {
    if (locked || actionLock.current) return;
    markBusy(true);
    setMessage("");
    setInvite(undefined);
    setCode("");
    autoInvite.current = false;
    try {
      await (await getDesktopRpc()).request.changeMobileQuickTunnel({ action });
      autoInvite.current = action !== "stop";
      nextProbe.current = 0;
      setState({ ...unavailable, quickTunnel: { active: action !== "stop" } });
    } catch {
      setMessage("无法切换隧道，请刷新状态后重试。");
    } finally {
      markBusy(false);
    }
  }

  useEffect(() => {
    if (quick && !quick.active) autoInvite.current = false;
    if (!autoInvite.current || !quick?.active || !canPair || locked) return;
    autoInvite.current = false;
    if (!state.bound && !state.awaitingApproval && !state.awaitingPickup) void createInvite();
  }, [state, locked, canPair, quick?.active]);

  async function saveOrigin() {
    if (
      locked ||
      actionLock.current ||
      !state.available ||
      !state.canConfigureOrigin ||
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
      setState({
        ...(await (await getDesktopRpc()).request.setMobilePairingOrigin({ origin })),
        quickTunnel: quick,
      });
      setOriginDraft(undefined);
      setInvite(undefined);
      setCode("");
      setAllowFull(false);
      setMessage("服务地址已保存。");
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
        setMessage("二维码已过期，可重新生成。");
      },
      Math.max(0, invite.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [invite]);

  async function createInvite() {
    if (locked || actionLock.current || !canPair) return;
    markBusy(true);
    setInvite(undefined);
    setAllowFull(false);
    setCode("");
    setMessage("");
    try {
      const value = await (await getDesktopRpc()).request.createMobilePairingInvite();
      setInvite({ ...value, instanceId: state.instanceId, origin: state.origin });
      setMessage("二维码已生成，两分钟内有效。");
    } catch {
      setMessage("无法生成二维码，请确认配对服务正在运行。");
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
    if (locked || actionLock.current || !state.available) return;
    markBusy(true);
    try {
      setState({
        ...(await (await getDesktopRpc()).request.setMobilePairingPersistent({ persistent })),
        quickTunnel: quick,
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
      setState({
        ...(await (
          await getDesktopRpc()
        ).request.setMobileDevicePermission({ bindingId: state.bindingId, permission, enabled })),
        quickTunnel: quick,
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
    <section className="settings-center-section">
      {quick && (
        <>
          <h3>连接方式</h3>
          <div className="settings-center-form-row">
            <span>
              <strong>Cloudflare 临时隧道</strong>
              <span>
                {quick.missing
                  ? "请安装 cloudflared 后重试。"
                  : remaining
                    ? `${remaining} 秒后${quick.active ? "自动重试" : "可再次申请"}`
                    : quick.active
                      ? "停止后恢复固定地址，临时配对失效。"
                      : state.bound && !state.persistent
                        ? "切换会断开当前非持久配对。"
                        : "无需域名。启动后通过临时公网地址配对，不覆盖固定配置。"}
              </span>
            </span>
            <div className="settings-pairing-controls">
              {quick.active && (
                <SettingsIconButton
                  icon="refresh"
                  label="重新申请临时地址并断开临时配对"
                  disabled={
                    locked ||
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
                  locked || editingOrigin || (!quick.active && (!state.available || !!remaining))
                }
                onClick={() => void changeTunnel(quick.active ? "stop" : "start")}
              >
                {quick.active ? "停止隧道" : "启动临时隧道"}
              </button>
            </div>
          </div>
        </>
      )}
      <h3>连接状态</h3>
      <div className="settings-center-form-row">
        <span>
          <strong>公网入口</strong>
          <span role="status">
            {state.tunnel ? (
              {
                reachable: "公网入口已连到本机",
                cloudflare530: "Cloudflare 入口异常（530），请检查隧道连接和域名配置",
                unreachable: "本机暂时无法访问公网入口",
                limited: "公网入口返回限流（429）",
                unexpected: "公网入口未返回本机配对服务标识",
              }[state.tunnel.status]
            ) : refreshing ? (
              <LoadingSkeleton scene="label" label="正在检测公网入口" />
            ) : !state.available ? (
              "等待配对服务就绪"
            ) : state.canConfigureOrigin && !state.origin ? (
              "请先配置服务地址"
            ) : state.canConfigureOrigin === false && !state.origin ? (
              "正在重新连接隧道…"
            ) : state.instanceId ? (
              "等待检测公网入口"
            ) : (
              "当前配对服务版本不支持公网检测"
            )}
            {state.tunnel && ` · ${new Date(state.tunnel.checkedAt).toLocaleTimeString()}`}
          </span>
        </span>
        <SettingsIconButton
          disabled={!isDesktop || locked}
          onClick={refreshNow}
          label={refreshing ? "刷新中…" : "刷新状态"}
          icon="refresh"
        />
      </div>
      <dl className="settings-facts">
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
        {(state.awaitingPickup || state.awaitingApproval) && (
          <div>
            <dt>配对进度</dt>
            <dd role="status">
              {state.awaitingPickup ? "已确认，等待手机领取凭据" : "手机已扫码，等待输入配对码"}
            </dd>
          </div>
        )}
        {state.host && (
          <div>
            <dt>本机</dt>
            <dd>{state.host}</dd>
          </div>
        )}
      </dl>
      {editingOrigin ? (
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
            <strong>服务地址</strong>
          </label>
          <p id={originId + "-hint"}>
            填写手机可访问的 HTTPS 地址。更换域名或端口后，已绑定的手机需重新扫码。
          </p>
          <div className="settings-pairing-controls">
            <input
              id={originId}
              ref={originInput}
              type="url"
              className="settings-path-input"
              placeholder="https://mobile.example.com"
              aria-invalid={!!originError}
              aria-describedby={originId + "-hint" + (originError ? " " + originId + "-error" : "")}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              disabled={!state.available || busy}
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
              disabled={locked || !originChanged}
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
            <strong>{quick?.active ? "临时地址" : "服务地址"}</strong>
            <span>
              <bdi dir="ltr">{state.origin || (state.available ? "尚未设置地址" : "暂不可用")}</bdi>
            </span>
          </span>
          {quick?.active && state.origin && (
            <SettingsIconButton
              icon="copy"
              label="复制临时地址"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(state.origin!);
                  setMessage("已复制临时地址。");
                } catch {
                  setMessage("复制失败，请手动复制临时地址。");
                }
              }}
            />
          )}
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
      )}
      <h3>绑定手机</h3>
      <div className="settings-center-form-row settings-mobile-pairing-actions">
        <span>
          <strong>扫码配对</strong>
        </span>
        <button
          type="button"
          className="settings-center-action"
          disabled={!canPair || locked}
          onClick={() => void createInvite()}
        >
          生成二维码
        </button>
      </div>
      {invite && canPair && (
        <div className="settings-mobile-pairing-qr">
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(invite.svg)}`}
            alt="手机配对二维码"
          />
        </div>
      )}
      <SettingsSwitchRow
        title="允许手机选择完全访问"
        description="仅影响新绑定，默认只读。"
        checked={allowFull}
        disabled={(!canPair && !canConfirm) || locked}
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
            disabled={(!canPair && !canConfirm) || locked}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            pattern="[0-9]{6}"
            value={code}
            onChange={(event) => setCode(event.currentTarget.value.replace(/\D/g, "").slice(0, 6))}
          />
          <button type="submit" className="settings-center-action" disabled={!canApprove || locked}>
            确认配对
          </button>
        </div>
      </form>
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
      {((state.available && !quick?.active) || state.bound) && <h3>绑定管理</h3>}
      {state.available && !quick?.active && (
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
      {message && (
        <p className="settings-center-status" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
