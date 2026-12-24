import { typeScale } from "../shared/theme/cardStyles";
import { SettingsCenter, type SettingsPage } from "../features/settings/SettingsCenter";
import { MotionPreferences } from "../shared/ui/MotionPreferences";
import { ProtocolMismatch, RetryLater } from "../infrastructure/relay/retry";
import { forgetSnapshot, forgetPermission } from "../infrastructure/storage/startupSnapshot";
import {
  bindingSlot as slot,
  backgroundNotificationAvailability,
  disableNotifications,
  enableNotifications,
  notificationsEnabled,
  notificationsMessages,
  refreshNotificationPush,
  supported,
  syncNotifications,
} from "../platform/notifications/systemNotifications";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { KeyboardSafeAreaView } from "../platform/KeyboardLayout";
import { Action, Header, SettingSwitch, usePalette } from "../shared/ui/Controls";
import { Projects } from "../features/projects/Projects";
import { LoadingSkeleton } from "../shared/ui/LoadingSkeleton";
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
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Store from "expo-secure-store";
import {
  isKey,
  readBinding,
  readInvitation,
  type DevicePermissions,
} from "@codexbun/mobile-protocol/pairing";
import { pairingMessages } from "../features/pairing/pairing";
import { sameBinding } from "../infrastructure/relay/relayBinding";
import { LanUpgradeRequired, lanPinFor } from "../infrastructure/relay/relayTransport";
import { pairingLifetime, type PendingPairing } from "../features/pairing/pendingPairing";
import { claimPairing, Denied } from "../features/pairing/pairingHttp";
import {
  useBindingLifecycle,
  type PairingPage,
  type HostConnection,
} from "./hooks/useBindingLifecycle";
import { useCompanionPreferences } from "./hooks/useCompanionPreferences";

export default function App() {
  return (
    <MotionPreferences>
      <Companion />
    </MotionPreferences>
  );
}

function Companion() {
  const [page, setPage] = useState<PairingPage>({ kind: "loading" });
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
  const {
    follow,
    theme,
    responseNotifications,
    prefReady,
    prefError,
    saveFollow,
    saveTheme,
    language,
    saveLanguage,
    saveResponseNotifications,
  } = useCompanionPreferences();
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
  useBindingLifecycle({
    page,
    active,
    pending,
    lock,
    setPage,
    setActive,
    setBusy,
    setHost,
    setConnection,
    setPermissions,
    say,
    showSettings,
  });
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
      {/* Bound conversation screens already handle keyboard avoidance. */}
      <KeyboardSafeAreaView
        avoidKeyboard={page.kind !== "bound"}
        style={{ flex: 1, backgroundColor: c.page }}
      >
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
            language={language}
            setLanguage={(value) => void action(() => saveLanguage(value))}
            setFollow={(value) => void action(() => saveFollow(value))}
            setTheme={(value) => void action(() => saveTheme(value))}
            device={
              <>
                <View style={[card, styles.connection]}>
                  {page.kind === "scan" && (
                    <Image
                      accessible={false}
                      source={require("../../../../asset/CodexBun-mobile.png")}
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
                            const r = await claimPairing(page, page.invite);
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
                    onValueChange={(next) => void action(() => saveResponseNotifications(next))}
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
                    title={notificationsMessages.systemNotifications}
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
                                  : notificationsMessages.installRequired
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
      </KeyboardSafeAreaView>
    </SafeAreaProvider>
  );
}
const styles = StyleSheet.create({
  welcome: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 28 },
  welcomeColumn: { width: "100%", maxWidth: 320, alignItems: "center", gap: 14 },
  heroTitle: { fontSize: 30, lineHeight: 38, fontWeight: "600", textAlign: "center" },
  lead: { maxWidth: 292, ...typeScale.reading, textAlign: "center" },
  heroAction: { width: "100%", maxWidth: 240, marginTop: 12 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 20, paddingVertical: 4 },
  connection: { paddingHorizontal: 20, paddingVertical: 22, gap: 14 },
  scanIllustration: { width: 56, height: 56, borderRadius: 16, alignSelf: "center" },
  cardTitle: { fontSize: 22, lineHeight: 30, fontWeight: "600" },
  hint: { ...typeScale.detail },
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
