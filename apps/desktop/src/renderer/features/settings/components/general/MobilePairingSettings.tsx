import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { useEffect, useId, useRef, useState } from "react";
import { locale } from "@codexbun/presentation/locale";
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
import { pairingMessages } from "./pairingLocale";
import "./mobile-pairing-settings.css";

const unavailable: DesktopPairingState = {
  available: false,
  bound: false,
  enabled: false,
  persistent: false,
};

const deviceControls: [DevicePermission, string, string?][] = [
  [
    "readProjects",
    pairingMessages.permissions.readProjects,
    pairingMessages.permissions.readProjectsDescription,
  ],
  ["otherModes", pairingMessages.permissions.otherModes],
  ["allowFull", pairingMessages.permissions.allowFull],
  ["approveRequests", pairingMessages.permissions.approveRequests],
  ["createProject", pairingMessages.permissions.createProject],
  ["createThread", pairingMessages.permissions.createThread],
];

const channels = {
  lan: {
    label: pairingMessages.channels.lanLabel,
    description: pairingMessages.channels.lanDescription,
    icon: "M3 4h12v8H3zM9 12v4m-4 0h8M6 8h6",
  },
  quick: {
    label: pairingMessages.channels.quickLabel,
    description: pairingMessages.channels.quickDescription,
    icon: "M5 14a3 3 0 0 1-.2-6 4.4 4.4 0 0 1 8.5-.5A3.3 3.3 0 0 1 13 14Z",
  },
  custom: {
    label: pairingMessages.channels.customLabel,
    description: pairingMessages.channels.customDescription,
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
      return pairingMessages.probe.reachable;
    case "cloudflare530":
      return pairingMessages.probe.cloudflare530;
    case "unreachable":
      return pairingMessages.probe.unreachable;
    case "limited":
      return pairingMessages.probe.limited;
    case "unexpected":
      return pairingMessages.probe.unexpected;
    case "websocketTimeout":
      return pairingMessages.probe.websocketTimeout;
    case "websocketUnavailable":
      return temporary
        ? pairingMessages.probe.temporaryWebsocketUnavailable
        : pairingMessages.probe.websocketUnavailable;
    default:
      return pairingMessages.probe.unknown;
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
  const [actionError, setActionError] = useState("");
  function reportError(reason: string) {
    setMessage("");
    setActionError(reason);
  }
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(isDesktop);
  const actionLock = useRef(false);
  const nextProbe = useRef(0);
  const pollEpoch = useRef(0);
  const autoInvite = useRef(false);
  const quick = state.quickTunnel;
  const cloudflaredUnavailable =
    state.startupFailure === "cloudflaredUnavailable" || (quick?.active && quick.missing);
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
    if (value) {
      pollEpoch.current++;
      setActionError("");
    } else setRefreshVersion((version) => version + 1);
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
      else if (newInvite) setInviteNotice(pairingMessages.invite.unavailable);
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
      reportError(pairingMessages.quick.switchError);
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
    setMessage(
      action.action === "start" ? pairingMessages.lan.starting : pairingMessages.lan.stopping,
    );
    try {
      const rpc = await getDesktopRpc();
      await rpc.request.changeMobileLan(action, { maxRequestTime: 25000 });
      setMessage(action.action === "stop" ? pairingMessages.lan.stopped : "");
      if (action.action === "stop") setViewedChannel((view) => (view === "lan" ? undefined : view));
    } catch {
      reportError(
        action.action === "start"
          ? pairingMessages.lan.startError
          : pairingMessages.lan.restoreError,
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
      setOriginError(pairingMessages.origin.invalid);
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
        state.bound ? pairingMessages.origin.savedAndUnpaired : pairingMessages.origin.saved,
      );
      nextProbe.current = 0;
    } catch {
      reportError(pairingMessages.origin.saveError);
    } finally {
      markBusy(false);
    }
  }

  useEffect(() => {
    if (!invite) return;
    const timer = setTimeout(
      () => {
        setInvite(undefined);
        setInviteNotice(pairingMessages.invite.expired);
      },
      Math.max(0, invite.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [invite]);

  async function copyAddress(address: string, label: string) {
    setActionError("");
    try {
      await navigator.clipboard.writeText(address);
      setMessage(pairingMessages.copied(label));
    } catch {
      reportError(pairingMessages.copyError(label));
    }
  }

  async function createInvite() {
    if (locked || actionLock.current || !canInvite) return;
    markBusy(true);
    setInvite(undefined);
    setInviteNotice(pairingMessages.invite.generating);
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
      setInviteNotice("");
      reportError(pairingMessages.invite.generateError);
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
      setMessage(
        result.approved ? pairingMessages.invite.approved : pairingMessages.invite.invalidCode,
      );
      if (result.approved) {
        setAllowFull(false);
        setCode("");
        setInvite(undefined);
      }
    } catch {
      reportError(pairingMessages.invite.submitError);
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
      setMessage(
        persistent
          ? pairingMessages.management.persistentEnabled
          : pairingMessages.management.sessionOnly,
      );
    } catch {
      reportError(pairingMessages.management.persistentSaveError);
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
      setMessage(pairingMessages.management.permissionsSaved);
    } catch {
      reportError(pairingMessages.management.permissionsSaveError);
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
      setMessage(pairingMessages.management.revoked);
    } catch {
      reportError(pairingMessages.management.revokeError);
    } finally {
      markBusy(false);
    }
  }

  return (
    <section className="settings-center-section settings-mobile-pairing">
      {cloudflaredUnavailable && (
        <Notification type="error">{pairingMessages.quick.missing}</Notification>
      )}
      {actionError && (
        <Notification type="error" onClose={() => setActionError("")}>
          {actionError}
        </Notification>
      )}
      <h3 id={channelId + "-label"}>{pairingMessages.connectionMethod}</h3>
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
                {option === "lan" && recommendLan && <small>{pairingMessages.recommended}</small>}
              </label>
            );
          })}
        </fieldset>
      )}
      {editingOrigin && browsingOther && !temporaryActive && (
        <p className="settings-center-status">{pairingMessages.origin.finishEditing}</p>
      )}
      {temporaryActive && browsingOther && (
        <div className="settings-center-form-row settings-mobile-active-channel">
          <span>
            <strong>{pairingMessages.stopFirst(runningLabel)}</strong>
            <span>{pairingMessages.temporaryPairingEnds}</span>
          </span>
          <button
            type="button"
            className="settings-center-action"
            disabled={locked || (lanMode && !lan)}
            onClick={() => void (lanMode ? changeLan({ action: "stop" }) : changeTunnel("stop"))}
          >
            {lanMode ? pairingMessages.lan.stop : pairingMessages.quick.stop}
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
              <strong>{pairingMessages.origin.title}</strong>
            </label>
            <p id={originId + "-hint"}>
              {pairingMessages.origin.description}
              {(state.origin || state.bound) && pairingMessages.origin.changeWarning}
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
                {pairingMessages.origin.save}
              </button>
              <button
                type="button"
                className="settings-center-action"
                disabled={busy}
                onClick={cancelOriginEdit}
              >
                {pairingMessages.origin.cancel}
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
              <strong>{pairingMessages.origin.title}</strong>
              <span>
                <bdi dir="ltr">
                  {state.origin ||
                    (state.available
                      ? pairingMessages.origin.notSet
                      : pairingMessages.origin.unavailable)}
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
                label={state.origin ? pairingMessages.origin.edit : pairingMessages.origin.set}
                icon="edit"
              />
            )}
          </div>
        ))}
      {channel === "custom" && !temporaryActive && (
        <details className="settings-mobile-channel-guide">
          <summary>{pairingMessages.origin.forwarding}</summary>
          {state.available && (
            <div className="settings-center-form-row settings-origin-summary">
              <span>
                <strong>{pairingMessages.origin.listenAddress}</strong>
                <span>
                  {state.localOrigin ? (
                    <bdi dir="ltr">{state.localOrigin}</bdi>
                  ) : (
                    pairingMessages.origin.noListenAddress
                  )}
                </span>
              </span>
              {state.localOrigin && (
                <SettingsIconButton
                  icon="copy"
                  label={pairingMessages.origin.copyListenAddress}
                  disabled={locked}
                  onClick={() =>
                    void copyAddress(state.localOrigin!, pairingMessages.origin.listenAddress)
                  }
                />
              )}
            </div>
          )}
          <p>{pairingMessages.origin.forwardingDescription}</p>
        </details>
      )}
      {channel === "quick" && quick?.active && state.origin && (
        <div className="settings-center-form-row settings-origin-summary">
          <span>
            <strong>{pairingMessages.quick.currentAddress}</strong>
            <span>
              <bdi dir="ltr">{state.origin}</bdi>
            </span>
          </span>
          <SettingsIconButton
            icon="copy"
            label={pairingMessages.quick.copyAddress}
            onClick={() => void copyAddress(state.origin!, pairingMessages.quick.address)}
          />
        </div>
      )}
      {channel === "quick" && quick && !lanMode && (
        <div className="settings-center-form-row">
          <span>
            <strong>{pairingMessages.quick.title}</strong>
            <span>
              {remaining && !quick.missing
                ? pairingMessages.quickCooldown(remaining, quick.active)
                : quick.active
                  ? pairingMessages.quick.disruptionWarning
                  : state.bound && !state.persistent
                    ? pairingMessages.nonPersistentWarning
                    : pairingMessages.quick.description}
            </span>
          </span>
          <div className="settings-pairing-controls">
            {quick.active && (
              <SettingsIconButton
                icon="refresh"
                label={pairingMessages.quick.requestNew}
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
              {quick.active ? pairingMessages.quick.stop : pairingMessages.quick.start}
            </button>
          </div>
        </div>
      )}
      {channel === "lan" && (lan || lanReady) && !quick?.active && (
        <div className="settings-center-form-row">
          <span>
            <strong>
              {lanMode ? pairingMessages.lan.temporaryConnection : pairingMessages.lan.pairing}
            </strong>
            <span>
              {lanMode
                ? pairingMessages.temporaryPairingEnds
                : pairingMessages.lan.trustedNetworkOnly}
            </span>
            {!lanMode && lan?.addresses.length === 0 && <span>{pairingMessages.lan.noIpv4}</span>}
            {!lanMode && state.bound && !state.persistent && (
              <span>{pairingMessages.nonPersistentWarning}</span>
            )}
          </span>
          <div className="settings-pairing-controls">
            {!lanMode && (
              <>
                <label htmlFor={lanId}>{pairingMessages.lan.localIpv4}</label>
                <SettingsSelect
                  id={lanId}
                  value={selectedLan}
                  disabled={locked || !state.available || !lan?.addresses.length}
                  onChange={(event) => setLanAddress(event.currentTarget.value)}
                  options={[
                    {
                      value: "",
                      label: lan?.addresses.length
                        ? pairingMessages.lan.selectAddress
                        : pairingMessages.lan.noPrivateAddress,
                    },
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
                {lanMode ? pairingMessages.lan.stop : pairingMessages.lan.start}
              </button>
            )}
          </div>
        </div>
      )}
      {channel === "lan" && (lan || lanReady) && !quick?.active && (
        <details className="settings-mobile-channel-guide">
          <summary>{pairingMessages.lan.guide}</summary>
          <p>{pairingMessages.lan.guideDescription}</p>
        </details>
      )}
      <div className="settings-mobile-section-heading">
        <h3>{pairingMessages.status.title}</h3>
        {browsingOther && (state.available || temporaryActive) && (
          <span className="settings-mobile-secondary">
            {pairingMessages.currentConnection(runningLabel)}
          </span>
        )}
      </div>
      <div className="settings-center-form-row">
        <span>
          <strong>
            {lanMode ? pairingMessages.status.lanHttps : pairingMessages.status.httpsEndpoint}
          </strong>
          <span role="status">
            {lanReady ? (
              <bdi dir="ltr">{state.origin}</bdi>
            ) : lanMode ? (
              pairingMessages.status.awaitingLan
            ) : state.tunnel ? (
              tunnelLabel(state.tunnel.status, !!quick?.active)
            ) : refreshing ? (
              <LoadingSkeleton scene="label" label={pairingMessages.status.checkingEndpoint} />
            ) : !state.available ? (
              pairingMessages.status.awaitingService
            ) : state.canConfigureOrigin && !state.origin ? (
              pairingMessages.status.configureAddress
            ) : state.canConfigureOrigin === false && !state.origin ? (
              pairingMessages.status.reconnecting
            ) : state.instanceId ? (
              pairingMessages.status.awaitingProbe
            ) : (
              pairingMessages.status.probeUnsupported
            )}
          </span>
        </span>
        <SettingsIconButton
          disabled={!isDesktop || locked}
          onClick={refreshNow}
          label={refreshing ? pairingMessages.status.refreshing : pairingMessages.status.refresh}
          icon="refresh"
        />
      </div>
      <dl className="settings-mobile-connection-facts">
        <div>
          <dt>{pairingMessages.status.pairingService}</dt>
          <dd aria-live="polite">
            {state.available
              ? pairingMessages.status.connected
              : cloudflaredUnavailable
                ? pairingMessages.status.disconnected
                : (state.detail ??
                  (refreshing ? (
                    <LoadingSkeleton scene="label" label={pairingMessages.status.loadingService} />
                  ) : (
                    pairingMessages.status.disconnected
                  )))}
          </dd>
        </div>
        <div>
          <dt>{pairingMessages.status.phonePairing}</dt>
          <dd aria-live="polite">
            {!state.available
              ? pairingMessages.status.unconfirmed
              : !state.bound
                ? pairingMessages.status.notPaired
                : state.enabled
                  ? pairingMessages.status.accessEnabled
                  : pairingMessages.status.accessPaused}
          </dd>
        </div>
      </dl>
      {(state.host || state.tunnel) && (
        <details className="settings-mobile-channel-guide">
          <summary>{pairingMessages.status.diagnostics}</summary>
          <dl>
            {state.host && (
              <div>
                <dt>{pairingMessages.status.localHost}</dt>
                <dd>{state.host}</dd>
              </div>
            )}
            {state.tunnel && (
              <div>
                <dt>{pairingMessages.status.lastCheck}</dt>
                <dd>{new Date(state.tunnel.checkedAt).toLocaleTimeString(locale)}</dd>
              </div>
            )}
          </dl>
        </details>
      )}
      <div className="settings-mobile-section-heading settings-mobile-pairing-actions">
        <h3>{pairingMessages.invite.pairPhone}</h3>
        <button
          type="button"
          className="settings-center-action settings-mobile-primary"
          disabled={!canInvite || locked}
          onClick={() => void createInvite()}
        >
          {pairingMessages.invite.generate}
        </button>
      </div>
      {waitingForPhone && (
        <p className="settings-center-status" role="status">
          {state.awaitingPickup
            ? pairingMessages.invite.awaitingPickup
            : pairingMessages.invite.awaitingCode}
        </p>
      )}
      {invite && canInvite && (
        <div className="settings-mobile-pairing-qr">
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(invite.svg)}`}
            alt={pairingMessages.invite.qrAlt}
          />
          <p className="settings-center-status">{pairingMessages.invite.qrDescription}</p>
        </div>
      )}
      {inviteNotice && !waitingForPhone && (
        <p className="settings-center-status" role="status">
          {inviteNotice}
        </p>
      )}
      <SettingsSwitchRow
        title={pairingMessages.invite.allowFull}
        description={pairingMessages.invite.allowFullDescription}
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
          <strong>{pairingMessages.invite.code}</strong>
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
            {pairingMessages.invite.confirm}
          </button>
        </div>
      </form>
      {((state.permissions && state.bindingId) ||
        (state.available && !quick?.active && !lanMode) ||
        state.bound) && (
        <details className="settings-mobile-channel-guide settings-mobile-management">
          <summary>{pairingMessages.management.title}</summary>
          {state.permissions && state.bindingId && (
            <>
              <h3>{pairingMessages.management.phonePermissions}</h3>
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
          {((state.available && !quick?.active && !lanMode) || state.bound) && (
            <h3>{pairingMessages.management.pairingTitle}</h3>
          )}
          {state.available && !quick?.active && !lanMode && (
            <SettingsSwitchRow
              title={pairingMessages.management.persistent}
              description={pairingMessages.management.persistentDescription}
              checked={state.persistent}
              disabled={locked}
              onChange={(value) => void changePersistent(value)}
            />
          )}
          {state.bound && (
            <div className="settings-center-form-row">
              <span>
                <strong>{pairingMessages.management.revokePhone}</strong>
              </span>
              <button
                type="button"
                className="settings-center-action"
                disabled={locked}
                onClick={() => void revoke()}
              >
                {pairingMessages.management.revoke}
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
