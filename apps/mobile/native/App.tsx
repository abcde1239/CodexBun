import { SettingsCenter, type SettingsPage, type Theme } from "./SettingsCenter";
import { MotionPreferences } from "./MotionPreferences";
import { fetchWithCooldown, jitter, ProtocolMismatch, RetryLater } from "./retry";
import { forgetSnapshot, forgetPermission } from "./startupSnapshot";
import { watchHost } from "./bindingSocket";
import {
  bindingSlot as slot,
  backgroundNotificationAvailability,
  disableNotifications,
  enableNotifications,
  notificationsEnabled,
  refreshNotificationPush,
  supported,
  syncNotifications,
} from "./systemNotifications";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Action, Header, SettingSwitch, usePalette } from "./Controls";
import { Projects } from "./Projects";
import { LoadingSkeleton } from "./LoadingSkeleton";
import { useEffect, useRef, useState } from "react";
import {
  AppState,
  Linking,
  Alert,
  BackHandler,
  Image,
  StatusBar,
  ScrollView,
  StyleSheet,
  Text,
  View,
  Appearance,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Store from "expo-secure-store";
import {
  devicePermissionKeys,
  isKey,
  readBinding,
  readInvitation,
  type Binding,
  type DevicePermissions,
} from "@codexbun/mobile-protocol/pairing";
import { validAlias } from "@codexbun/mobile-protocol";
import { notificationsMessages } from "./messages/notifications";
import { pairingMessages } from "./messages/pairing";
import { sameBinding, type RelayTarget } from "./relayBinding";
import { LanUpgradeRequired, lanPinFor } from "./relayTransport";
import { pairingLifetime, readPendingPairing, type PendingPairing } from "./pendingPairing";
import { settingsMessages } from "./messages/settings";
type Page =
  | { kind: "loading" | "home" | "scan" }
  | ({ kind: "offer"; invite: string } & RelayTarget)
  | PendingPairing
  | { kind: "bound"; binding: Binding };
type HostConnection = "offline" | "httpOnly" | "recovering" | "live";
class Denied extends Error {
  constructor(readonly instance?: string) {
    super("Pairing request refused");
  }
}
function hostPermissions(value: unknown): DevicePermissions | undefined {
  if (!value || typeof value !== "object") return;
  const record = value as Partial<DevicePermissions>;
  if (
    devicePermissionKeys.every(
      (key) =>
        typeof record[key] === "boolean" ||
        (key === "approveRequests" && record[key] === undefined),
    )
  )
    return record as DevicePermissions;
}
async function api(
  target: RelayTarget,
  path: string,
  method: string,
  token?: string,
  invite?: string,
  recovery?: string,
) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetchWithCooldown(target, path, {
      method,
      redirect: "error",
      signal: ctrl.signal,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(invite ? { "Content-Type": "application/json" } : {}),
        ...(recovery ? { "X-CodexBun-Pickup": recovery } : {}),
      },
      ...(invite ? { body: JSON.stringify({ invite, recoverPickup: true }) } : {}),
    });
    if (res.status === 403) {
      // Only forget credentials on a pairing-service refusal. A tunnel can return its own 403.
      const instance = res.headers.get("x-codexbun-instance");
      if (instance && res.headers.get("content-type")?.startsWith("application/json"))
        throw new Denied(instance);
      if (
        path !== "/v1/host" &&
        !recovery &&
        res.headers.get("content-type")?.startsWith("application/json") &&
        JSON.stringify(await res.json()) === "{}"
      )
        throw new Denied(); // Legacy invitation refusal. Only a marked host refusal may erase a binding.
      throw new Error();
    }
    if (!res.ok) throw new Error();
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}
export default function App() {
  return (
    <MotionPreferences>
      <Companion />
    </MotionPreferences>
  );
}

function Companion() {
  const [page, setPage] = useState<Page>({ kind: "loading" });
  const [message, say] = useState("");
  const [host, setHost] = useState("");
  const [connection, setConnection] = useState<HostConnection>("offline");
  const [permissions, setPermissions] = useState<DevicePermissions>();
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(AppState.currentState !== "background");
  const [permission, ask] = useCameraPermissions();
  const scanned = useRef(false);
  const lock = useRef(false);
  const pending = useRef<PendingPairing | null>(null);
  const [follow, setFollow] = useState(true);
  const [theme, setTheme] = useState<Theme>("auto");
  const [responseNotifications, setResponseNotifications] = useState(true);
  const [prefReady, setPrefReady] = useState(false);
  const [prefError, setPrefError] = useState("");
  useEffect(() => {
    let live = true;
    Promise.all([
      Store.getItemAsync("codexbun.followReplies"),
      Store.getItemAsync("codexbun.theme"),
      Store.getItemAsync("codexbun.responseNotifications"),
    ])
      .then(([following, storedTheme, notifications]) => {
        if (!live) return;
        setFollow(following !== "false");
        const next = storedTheme === "dark" || storedTheme === "light" ? storedTheme : "auto";
        Appearance.setColorScheme(next);
        setTheme(next);
        setResponseNotifications(notifications !== "false");
      })
      .catch(() => {
        if (live) setPrefError(settingsMessages.preferencesUnavailable);
      })
      .finally(() => {
        if (live) setPrefReady(true);
      });
    return () => {
      live = false;
    };
  }, []);
  const [settings, showSettings] = useState<SettingsPage | null>(null);
  const [backgroundEnabled, setBackgroundEnabled] = useState<boolean | undefined>();
  const [availability, setAvailability] =
    useState<Awaited<ReturnType<typeof backgroundNotificationAvailability>>>();
  const [notificationNote, setNotificationNote] = useState("");
  const [pushStatus, setPushStatus] =
    useState<Awaited<ReturnType<typeof refreshNotificationPush>>>();
  useEffect(() => {
    let live = true;
    setNotificationNote("");
    setPushStatus(undefined);
    setBackgroundEnabled(undefined);
    setAvailability(undefined);
    if (page.kind === "bound" && active) {
      void backgroundNotificationAvailability().then(
        (value) => {
          if (live) setAvailability(value);
        },
        () => {
          /* Opening the switch rechecks native availability. */
        },
      );
      void notificationsEnabled(page.binding)
        .then(async (value) => {
          if (live) setBackgroundEnabled(value);
          if (value && live) {
            const status = await refreshNotificationPush(page.binding);
            if (live) setPushStatus(status);
          }
        })
        .catch(() => {
          if (live) setNotificationNote(notificationsMessages.notificationSettingsUnavailable);
        });
    }
    return () => {
      live = false;
    };
  }, [page, active]);
  useEffect(() => {
    if (!supported || page.kind !== "bound" || !backgroundEnabled) return;
    let disposed = false;
    let subscription: { remove(): void } | undefined;
    void import("expo-notifications")
      .then((notifications) => {
        if (disposed) return;
        subscription = notifications.addPushTokenListener((token) => {
          void refreshNotificationPush(page.binding, token)
            .then((status) => {
              if (!disposed) setPushStatus(status);
            })
            .catch(() => {
              if (!disposed) setPushStatus("provider-error");
            });
        });
      })
      .catch(() => {});
    return () => {
      disposed = true;
      subscription?.remove();
    };
  }, [page, backgroundEnabled]);
  useEffect(() => {
    if (!active || page.kind !== "bound" || !backgroundEnabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 5000;
    const check = async () => {
      try {
        const enabled = await syncNotifications();
        delay = 5000;
        if (!enabled) {
          if (live) setBackgroundEnabled(false);
          return;
        }
      } catch {
        delay = Math.min(delay * 2, 60000);
      }
      if (live) timer = setTimeout(() => void check(), delay);
    };
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [page, active, backgroundEnabled]);
  const c = usePalette();
  useEffect(() => {
    let alive = true;
    Store.getItemAsync(slot)
      .then((raw) => {
        if (!alive) return;
        const b = readBinding(raw);
        const saved = b ? null : readPendingPairing(raw);
        pending.current = saved;
        if (saved && saved.until > Date.now()) showSettings("device");
        setPage(b ? { kind: "bound", binding: b } : (saved ?? { kind: "home" }));
      })
      .catch(() => {
        if (alive) {
          say(pairingMessages.secureStorageUnavailable);
          setPage({ kind: "home" });
        }
      });
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") setConnection("offline");
      setActive(s === "active");
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  useEffect(() => {
    if (!active || (page.kind !== "pending" && page.kind !== "bound")) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let stopWatching: (() => void) | undefined;
    let reconnectDelay = 1000;
    let rejectedInstance: string | undefined;
    let checking = false;
    let pickup: Binding | undefined;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (alive) timer = setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      if (checking) return;
      if (page.kind === "pending" && lock.current) return schedule(250);
      checking = true;
      let delay = 2000;
      try {
        if (page.kind === "pending") {
          if (Date.now() >= page.until) throw new Denied();
          const r = pickup
            ? { status: "bound" }
            : await api(page, "/v1/poll", "POST", page.ticket, undefined, page.recovery);
          if (!alive || pending.current !== page) return;
          const binding =
            pickup ??
            (r.status === "bound" && isKey(r.token) && validAlias(r.host)
              ? {
                  origin: page.origin,
                  token: r.token,
                  ...(page.lanPin !== undefined && { lanPin: page.lanPin }),
                }
              : undefined);
          if (binding) {
            // Older services consume the ticket; keep the token in memory for retries.
            // A recoverable ticket is checked again to catch revocation during a retry.
            if (!page.recovery) pickup = binding;
            // A tunnel can reconnect between the pickup and the first authorized request.
            const verified = await api(binding, "/v1/host", "GET", binding.token).catch(
              (error: unknown) => {
                if (error instanceof Denied) throw new Error("Pairing pickup not yet reachable");
                throw error;
              },
            );
            if (!alive || pending.current !== page) return;
            if (Date.now() >= page.until) throw new Denied();
            if (!validAlias(verified.host)) throw new Error("Invalid host status");
            if (lock.current) return schedule(250);
            lock.current = true;
            setBusy(true);
            try {
              await Store.setItemAsync(slot, JSON.stringify(binding));
              pending.current = null;
            } finally {
              lock.current = false;
              setBusy(false);
            }
            setHost(verified.host);
            setPermissions(hostPermissions(verified.permissions));
            setConnection(verified.hostStream === true ? "recovering" : "httpOnly");
            say(pairingMessages.bindingConfirmed);
            showSettings(null);
            setPage({ kind: "bound", binding });
            return;
          }
          if (r.status !== "pending") throw new Error();
          reconnectDelay = 1000;
          say(pairingMessages.verifyDesktopCode);
        } else {
          const r = await api(page.binding, "/v1/host", "GET", page.binding.token);
          if (!alive) return;
          if (!validAlias(r.host)) throw new Error();
          rejectedInstance = undefined;
          const next = hostPermissions(r.permissions);
          setPermissions((previous) =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
          );
          setHost(r.host);
          say("");
          if (r.hostStream !== true) {
            stopWatching?.();
            stopWatching = undefined;
            setConnection("httpOnly");
            reconnectDelay = 1000;
          } else {
            // HTTPS keeps project actions usable; only valid presence establishes realtime.
            setConnection((current) => (current === "live" ? current : "recovering"));
            if (!stopWatching) {
              try {
                stopWatching = watchHost(
                  page.binding,
                  (host) => {
                    if (!alive) return;
                    reconnectDelay = 1000;
                    setHost(host);
                    setConnection("live");
                  },
                  () => {
                    if (!alive) return;
                    stopWatching = undefined;
                    setConnection("recovering");
                    if (!checking) schedule(jitter(reconnectDelay));
                    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
                  },
                );
              } catch {
                // A native socket constructor error must not discard HTTP reachability.
              }
            }
          }
          delay = 10000;
        }
      } catch (e) {
        if (!alive) return;
        if (page.kind === "bound") {
          setConnection("offline");
          stopWatching?.();
          stopWatching = undefined;
          if (!(e instanceof Denied)) rejectedInstance = undefined;
        }
        if (e instanceof LanUpgradeRequired) {
          say(pairingMessages.lanUpgradeRequired);
          showSettings("device");
          return;
        }
        if (e instanceof Denied) {
          if (page.kind === "pending") {
            if (pending.current !== page) return;
            if (lock.current) return schedule(250);
            lock.current = true;
            setBusy(true);
            try {
              if (page.recovery) await Store.deleteItemAsync(slot);
              pending.current = null;
            } catch {
              say(pairingMessages.retryingConnection);
              schedule(jitter(reconnectDelay));
              reconnectDelay = Math.min(reconnectDelay * 2, 15000);
              return;
            } finally {
              lock.current = false;
              setBusy(false);
            }
          } else {
            if (!e.instance || rejectedInstance !== e.instance) {
              rejectedInstance = e.instance;
              say(pairingMessages.checkingBindingStatus);
              schedule(1000);
              return;
            }
            try {
              const stored = readBinding(await Store.getItemAsync(slot));
              if (!alive) return;
              if (sameBinding(stored, page.binding)) await Store.deleteItemAsync(slot);
            } catch {
              // Do not return home claiming the binding is gone while the same
              // credential could still be restored from SecureStore on restart.
              say(pairingMessages.checkingBindingStatus);
              schedule(jitter(reconnectDelay));
              reconnectDelay = Math.min(reconnectDelay * 2, 15000);
              return;
            }
            await Promise.all([forgetPermission(page.binding), forgetSnapshot(page.binding)]);
            await disableNotifications(page.binding).catch(() => {});
          }
          if (page.kind === "bound" && !alive) return;
          setHost("");
          setPermissions(undefined);
          setPage({ kind: "home" });
          say(pairingMessages.invitationExpired);
          return;
        }
        delay =
          e instanceof RetryLater
            ? Math.min(2147483647, Math.max(1, e.until - Date.now()))
            : jitter(reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, 15000);
        say(e instanceof ProtocolMismatch ? e.message : pairingMessages.retryingConnection);
        if (e instanceof ProtocolMismatch && page.kind === "bound") {
          showSettings("device");
          return;
        }
      } finally {
        checking = false;
      }
      if (page.kind === "pending") delay = Math.min(delay, Math.max(0, page.until - Date.now()));
      schedule(delay);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
      stopWatching?.();
    };
  }, [page, active]);
  const closeSettings = () => {
    if (lock.current) return;
    if (page.kind === "pending") {
      exitPairing("");
    } else if (page.kind === "scan" || page.kind === "offer") {
      say("");
      setPage({ kind: "home" });
    } else showSettings(settings === "overview" ? null : "overview");
  };
  useEffect(() => {
    if (!settings) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      closeSettings();
      return true;
    });
    return () => sub.remove();
  }, [settings, busy, page.kind]);
  const btn = (label: string, onPress: () => void, primary = false) => (
    <View style={{ alignSelf: primary ? "stretch" : "center" }}>
      <Action primary={primary} label={label} disabled={busy} onPress={onPress} />
    </View>
  );
  const text = (v: string) => (
    <Text selectable style={[styles.hint, { color: c.soft }]}>
      {v}
    </Text>
  );
  const action = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      say(
        e instanceof LanUpgradeRequired
          ? pairingMessages.lanUpgradeRequired
          : e instanceof ProtocolMismatch
            ? e.message
            : e instanceof Denied
              ? pairingMessages.invalidInvitation
              : e instanceof RetryLater
                ? pairingMessages.retryAfter(Math.max(1, Math.ceil((e.until - Date.now()) / 1000)))
                : pairingMessages.actionFailed,
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const exitPairing = (notice: string) =>
    void action(async () => {
      if (!pending.current) return;
      if (pending.current.recovery) await Store.deleteItemAsync(slot);
      pending.current = null;
      say(notice);
      setPage({ kind: "home" });
    });
  const savePreference = (key: string, value: string, apply: () => void) =>
    void action(async () => {
      try {
        await Store.setItemAsync(key, value);
        apply();
        setPrefError("");
      } catch {
        setPrefError(settingsMessages.preferencesNotSaved);
      }
    });
  const startScan = () =>
    void action(async () => {
      showSettings("device");
      const p = permission?.granted ? permission : await ask();
      if (!p.granted) {
        say(pairingMessages.cameraPermissionRequired);
        return;
      }
      scanned.current = false;
      say("");
      setPage({ kind: "scan" });
    });
  const card = [styles.card, { backgroundColor: c.nav, borderColor: c.line }];
  const httpReachable = active && connection !== "offline";
  const deviceStatus = !httpReachable
    ? pairingMessages.waitingForDesktop
    : connection === "recovering"
      ? pairingMessages.realtimeRecovering
      : pairingMessages.connected;
  const pairingHint = pairingMessages.pairingHint;
  const activePushStatus = backgroundEnabled ? pushStatus : undefined;
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.page }}>
        <StatusBar barStyle={c.page === "#ffffff" ? "dark-content" : "light-content"} />
        <View style={{ flex: 1, display: settings ? "none" : "flex" }}>
          {page.kind === "bound" ? (
            <Projects
              key={JSON.stringify([page.binding.origin, page.binding.token, page.binding.lanPin])}
              connected={httpReachable}
              devicePermissions={permissions}
              binding={page.binding}
              follow={follow}
              responseNotifications={responseNotifications}
              active={active}
              visible={!settings}
              settings={() => showSettings("overview")}
            />
          ) : (
            <>
              <Header title="CodexBun" settings={() => showSettings("overview")} />
              {page.kind === "loading" ? (
                <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
                  <LoadingSkeleton page="welcome" label={pairingMessages.checkingBinding} />
                </View>
              ) : (
                <ScrollView contentContainerStyle={styles.welcome}>
                  <View style={styles.welcomeColumn}>
                    <Text accessibilityRole="header" style={[styles.heroTitle, { color: c.ink }]}>
                      {pairingMessages.connectDesktop}
                    </Text>
                    <Text style={[styles.lead, { color: c.soft }]}>{pairingHint}</Text>
                    {page.kind === "home" && (
                      <View style={styles.heroAction}>
                        <Action
                          primary
                          label={pairingMessages.scanToConnect}
                          onPress={startScan}
                          disabled={busy}
                        />
                      </View>
                    )}
                    {!!message && page.kind === "home" && (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={{ color: c.soft, textAlign: "center" }}
                      >
                        {message}
                      </Text>
                    )}
                  </View>
                </ScrollView>
              )}
            </>
          )}
        </View>
        {settings && (
          <SettingsCenter
            page={settings}
            back={closeSettings}
            navigate={showSettings}
            deviceSummary={
              page.kind === "bound"
                ? pairingMessages.desktopStatus(host || pairingMessages.boundDesktop, deviceStatus)
                : page.kind === "loading"
                  ? undefined
                  : pairingMessages.noBoundDesktop
            }
            notificationSummary={
              !prefReady
                ? undefined
                : backgroundEnabled
                  ? notificationsMessages.systemNotificationsEnabled
                  : responseNotifications
                    ? notificationsMessages.completionNoticesEnabled
                    : notificationsMessages.completionNoticesDisabled
            }
            ready={prefReady && !busy}
            preferencesLoading={!prefReady}
            error={prefError}
            follow={follow}
            theme={theme}
            setFollow={(value) =>
              savePreference("codexbun.followReplies", String(value), () => setFollow(value))
            }
            setTheme={(value) =>
              savePreference("codexbun.theme", value, () => {
                Appearance.setColorScheme(value);
                setTheme(value);
              })
            }
            device={
              <>
                <View style={[card, styles.connection]}>
                  {page.kind === "scan" && (
                    <Image
                      accessible={false}
                      source={require("../../../asset/CodexBun-mobile.png")}
                      style={styles.scanIllustration}
                    />
                  )}
                  {page.kind !== "loading" && (
                    <Text accessibilityRole="header" style={[styles.cardTitle, { color: c.ink }]}>
                      {page.kind === "bound"
                        ? host || pairingMessages.boundDesktop
                        : page.kind === "scan"
                          ? pairingMessages.scanPairingCode
                          : page.kind === "offer"
                            ? pairingMessages.confirmThisDesktop
                            : page.kind === "pending"
                              ? pairingMessages.confirmOnDesktop
                              : pairingMessages.connectDesktop}
                    </Text>
                  )}
                  {page.kind === "bound" && (
                    <>
                      <Text
                        accessibilityLiveRegion="polite"
                        style={[
                          styles.deviceStatus,
                          { backgroundColor: c.fill, color: httpReachable ? c.ink : c.soft },
                        ]}
                      >
                        {deviceStatus}
                      </Text>
                      <View style={[styles.address, { backgroundColor: c.fill }]}>
                        <Text style={[styles.hint, { color: c.soft }]}>
                          {pairingMessages.connectionAddress}
                        </Text>
                        <Text selectable style={[styles.hint, { color: c.ink }]}>
                          {page.binding.origin}
                        </Text>
                      </View>
                    </>
                  )}
                  {page.kind === "loading" && (
                    <LoadingSkeleton page="device" label={pairingMessages.checkingBinding} />
                  )}
                  {page.kind === "home" && (
                    <>
                      <Text style={[styles.hint, { color: c.soft }]}>{pairingHint}</Text>
                      <Action
                        primary
                        label={pairingMessages.scanDesktopPairingCode}
                        onPress={startScan}
                        disabled={busy}
                      />
                      {permission?.canAskAgain === false &&
                        !permission.granted &&
                        btn(
                          pairingMessages.openSystemSettings,
                          () => void action(() => Linking.openSettings()),
                        )}
                    </>
                  )}
                  {page.kind === "scan" && (
                    <>
                      {text(pairingMessages.scanHint)}
                      {active && (
                        <CameraView
                          style={styles.camera}
                          facing="back"
                          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                          onMountError={() => {
                            setPage({ kind: "home" });
                            say(pairingMessages.cameraUnavailable);
                          }}
                          onBarcodeScanned={({ data }) => {
                            if (scanned.current) return;
                            const q = readInvitation(data);
                            if (!q) {
                              say(pairingMessages.invalidPairingCode);
                              return;
                            }
                            try {
                              lanPinFor(q);
                            } catch (error) {
                              say(
                                error instanceof LanUpgradeRequired
                                  ? pairingMessages.lanUpgradeRequired
                                  : pairingMessages.invalidPairingCode,
                              );
                              return;
                            }
                            scanned.current = true;
                            say("");
                            setPage({ kind: "offer", ...q });
                          }}
                        />
                      )}
                      {btn(pairingMessages.cancelScan, () => setPage({ kind: "home" }))}
                    </>
                  )}
                  {page.kind === "offer" && (
                    <>
                      {text(pairingMessages.bindingScope)}
                      <View style={[styles.address, { backgroundColor: c.fill }]}>
                        <Text style={[styles.hint, { color: c.soft }]}>
                          {pairingMessages.connectionAddress}
                        </Text>
                        <Text selectable style={[styles.hint, { color: c.ink }]}>
                          {page.origin}
                        </Text>
                      </View>
                      {btn(
                        pairingMessages.requestBinding,
                        () =>
                          void action(async () => {
                            const until = Date.now() + pairingLifetime;
                            const r = await api(page, "/v1/claim", "POST", undefined, page.invite);
                            if (
                              !isKey(r.ticket) ||
                              typeof r.short !== "string" ||
                              !/^\d{6}$/.test(r.short)
                            )
                              throw new Error();
                            const next: PendingPairing = {
                              kind: "pending",
                              origin: page.origin,
                              ...(page.lanPin !== undefined && { lanPin: page.lanPin }),
                              ticket: r.ticket,
                              recovery: isKey(r.recovery) ? r.recovery : undefined,
                              short: r.short,
                              until,
                            };
                            if (next.recovery) await Store.setItemAsync(slot, JSON.stringify(next));
                            pending.current = next;
                            say("");
                            setPage(next);
                          }),
                        true,
                      )}
                      {btn(pairingMessages.cancel, () => setPage({ kind: "home" }))}
                    </>
                  )}
                  {page.kind === "pending" && (
                    <>
                      {text(pairingMessages.verifyShortCodeHint)}
                      <Text
                        selectable
                        accessibilityLabel={pairingMessages.phonePairingCode(
                          page.short.split("").join(" "),
                        )}
                        style={[styles.code, { color: c.ink, backgroundColor: c.fill }]}
                      >
                        {page.short.slice(0, 3)} {page.short.slice(3)}
                      </Text>
                      {btn(pairingMessages.exitPairing, () =>
                        exitPairing(pairingMessages.pairingExited),
                      )}
                    </>
                  )}
                  {!!message && (
                    <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: c.soft }]}>
                      {message}
                    </Text>
                  )}
                </View>
                {page.kind === "bound" && (
                  <View style={[card, styles.connection]}>
                    <Text accessibilityRole="header" style={[styles.cardTitle, { color: c.ink }]}>
                      {pairingMessages.unbind}
                    </Text>
                    <Action
                      label={pairingMessages.forgetLocalBinding}
                      danger
                      disabled={busy}
                      onPress={() =>
                        Alert.alert(
                          pairingMessages.forgetDesktopQuestion,
                          pairingMessages.forgetBindingExplanation,
                          [
                            { text: pairingMessages.cancel, style: "cancel" },
                            {
                              text: pairingMessages.forgetBinding,
                              style: "destructive",
                              onPress: () =>
                                void action(async () => {
                                  if (
                                    sameBinding(
                                      readBinding(await Store.getItemAsync(slot)),
                                      page.binding,
                                    )
                                  )
                                    await Store.deleteItemAsync(slot);
                                  await disableNotifications(page.binding).catch(() => {});
                                  await Promise.all([
                                    forgetPermission(page.binding),
                                    forgetSnapshot(page.binding),
                                  ]);
                                  setHost("");
                                  setConnection("offline");
                                  setPermissions(undefined);
                                  say(pairingMessages.bindingCleared);
                                  setPage({ kind: "home" });
                                }),
                            },
                          ],
                        )
                      }
                    />
                  </View>
                )}
              </>
            }
            notifications={
              <View style={card}>
                {!prefReady ? (
                  <LoadingSkeleton
                    page="settings-row"
                    label={notificationsMessages.loadingThreadNotificationSettings}
                  />
                ) : (
                  <SettingSwitch
                    title={notificationsMessages.threadResponseNotices}
                    description={notificationsMessages.threadResponseNoticeHint}
                    value={responseNotifications}
                    disabled={busy || !prefReady}
                    onValueChange={(next) =>
                      savePreference("codexbun.responseNotifications", String(next), () =>
                        setResponseNotifications(next),
                      )
                    }
                  />
                )}
                <View style={[styles.divider, { backgroundColor: c.line }]} />
                {supported &&
                page.kind === "bound" &&
                backgroundEnabled === undefined &&
                !notificationNote ? (
                  <LoadingSkeleton
                    page="settings-row"
                    label={notificationsMessages.loadingSystemNotificationSettings}
                  />
                ) : (
                  <SettingSwitch
                    title={notificationsMessages.androidSystemNotifications}
                    description={
                      activePushStatus === "accepted"
                        ? notificationsMessages.wakeRequestReceived
                        : activePushStatus === "registered"
                          ? notificationsMessages.pushRegistered
                          : activePushStatus === "provider-error"
                            ? notificationsMessages.pushUnavailable
                            : supported && page.kind !== "bound"
                              ? notificationsMessages.bindToEnableNotifications
                              : availability === "restricted"
                                ? notificationsMessages.backgroundChecksRestricted
                                : supported
                                  ? notificationsMessages.backgroundNotificationHint
                                  : notificationsMessages.androidInstallRequired
                    }
                    value={backgroundEnabled === true}
                    disabled={
                      !supported || backgroundEnabled === undefined || page.kind !== "bound" || busy
                    }
                    onValueChange={(next) => {
                      if (page.kind !== "bound") return;
                      void action(async () => {
                        try {
                          if (next) setPushStatus(await enableNotifications(page.binding));
                          else await disableNotifications(page.binding);
                          if (!next) setPushStatus(undefined);
                          setBackgroundEnabled(next);
                          setNotificationNote("");
                        } catch (error) {
                          setNotificationNote(
                            error instanceof Error && error.message
                              ? error.message
                              : notificationsMessages.checkDesktopShare,
                          );
                        }
                      });
                    }}
                  />
                )}
                {backgroundEnabled &&
                  page.kind === "bound" &&
                  btn(
                    notificationsMessages.checkDesktopResponses,
                    () =>
                      void action(async () => {
                        try {
                          await syncNotifications();
                          const enabled = await notificationsEnabled(page.binding);
                          setPushStatus(
                            enabled ? await refreshNotificationPush(page.binding) : undefined,
                          );
                          setBackgroundEnabled(enabled);
                          setNotificationNote(
                            enabled
                              ? notificationsMessages.responsesChecked
                              : notificationsMessages.notificationsDisabled,
                          );
                        } catch {
                          setNotificationNote(notificationsMessages.notificationSyncFailed);
                        }
                      }),
                  )}
                {!!notificationNote && (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.hint,
                      { color: c.soft, marginHorizontal: 16, marginVertical: 8 },
                    ]}
                  >
                    {notificationNote}
                  </Text>
                )}
              </View>
            }
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
const styles = StyleSheet.create({
  welcome: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 28 },
  welcomeColumn: { width: "100%", maxWidth: 320, alignItems: "center", gap: 14 },
  heroTitle: { fontSize: 32, fontWeight: "700", textAlign: "center" },
  lead: { maxWidth: 292, fontSize: 16, lineHeight: 25, textAlign: "center" },
  heroAction: { width: "100%", maxWidth: 240, marginTop: 12 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 20, paddingVertical: 4 },
  connection: { paddingHorizontal: 20, paddingVertical: 22, gap: 14 },
  scanIllustration: { width: 56, height: 56, borderRadius: 16, alignSelf: "center" },
  cardTitle: { fontSize: 23, fontWeight: "700" },
  hint: { fontSize: 14, lineHeight: 22 },
  address: { padding: 12, gap: 3, borderRadius: 12 },
  deviceStatus: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    fontWeight: "600",
  },
  code: {
    fontSize: 36,
    letterSpacing: 2,
    borderRadius: 14,
    padding: 12,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
  },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 16 },
  camera: { aspectRatio: 1, width: "100%", borderRadius: 14, overflow: "hidden" },
});
