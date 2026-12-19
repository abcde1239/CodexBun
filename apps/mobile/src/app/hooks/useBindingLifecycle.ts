import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import { AppState } from "react-native";
import * as Store from "expo-secure-store";
import { validAlias } from "@codexbun/mobile-protocol";
import {
  isKey,
  readBinding,
  type Binding,
  type DevicePermissions,
} from "@codexbun/mobile-protocol/pairing";
import { forgetSnapshot, forgetPermission } from "../../infrastructure/storage/startupSnapshot";
import { watchHost } from "../../infrastructure/relay/bindingSocket";
import { sameBinding, type RelayTarget } from "../../infrastructure/relay/relayBinding";
import { LanUpgradeRequired } from "../../infrastructure/relay/relayTransport";
import { jitter, ProtocolMismatch, RetryLater } from "../../infrastructure/relay/retry";
import {
  bindingSlot as slot,
  disableNotifications,
} from "../../platform/notifications/systemNotifications";
import { hostPermissions } from "../../features/pairing/hostPermissions";
import { Denied, pollPairing, readPairingHost } from "../../features/pairing/pairingHttp";
import { pairingMessages } from "../../features/pairing/pairing";
import { readPendingPairing, type PendingPairing } from "../../features/pairing/pendingPairing";

export type PairingPage =
  | { kind: "loading" | "home" | "scan" }
  | ({ kind: "offer"; invite: string } & RelayTarget)
  | PendingPairing
  | { kind: "bound"; binding: Binding };
export type HostConnection = "offline" | "httpOnly" | "recovering" | "live";

interface BindingLifecycle {
  page: PairingPage;
  active: boolean;
  pending: RefObject<PendingPairing | null>;
  lock: RefObject<boolean>;
  setPage: Dispatch<SetStateAction<PairingPage>>;
  setActive: (active: boolean) => void;
  setBusy: (busy: boolean) => void;
  setHost: (host: string) => void;
  setConnection: Dispatch<SetStateAction<HostConnection>>;
  setPermissions: Dispatch<SetStateAction<DevicePermissions | undefined>>;
  say: (message: string) => void;
  showSettings: (page: "device" | null) => void;
}

export function useBindingLifecycle({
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
}: BindingLifecycle) {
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
            : await pollPairing(page, page.ticket, page.recovery);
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
            const verified = await readPairingHost(binding, binding.token).catch(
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
          const r = await readPairingHost(page.binding, page.binding.token);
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
}
