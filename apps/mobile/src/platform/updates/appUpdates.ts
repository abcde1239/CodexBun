import { useSyncExternalStore } from "react";
import { AppState, Linking } from "react-native";
import { requireOptionalNativeModule } from "expo";
import * as Store from "expo-secure-store";
import { expo } from "../../../app.json";
import {
  interval,
  releases,
  verifyRelease,
  type Release,
} from "../../../../../packages/update-protocol/index";
import { signingPublicKey } from "../../../../../packages/update-protocol/key";

type NativeUpdates = {
  feed(): Promise<string>;
  verify(payload: string, signature: string, key: string): Promise<boolean>;
  prepare(tag: string, size: number, digest: string, code: number): Promise<boolean>;
  install(size: number, digest: string, code: number): Promise<boolean>;
};
const native = requireOptionalNativeModule<NativeUpdates>("CodexBunUpdates");
const slot = "codexbun.appUpdates.v1";
export const mobileVersion = expo.version;
type State = {
  phase:
    | "idle"
    | "checking"
    | "available"
    | "latest"
    | "downloading"
    | "ready"
    | "installing"
    | "permission"
    | "error"
    | "unsupported";
  auto: boolean;
  target?: Release["android"];
  saving?: boolean;
};
let state: State = { phase: native ? "idle" : "unsupported", auto: true };
const listeners = new Set<() => void>();
function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export const useMobileUpdate = () => useSyncExternalStore(subscribe, () => state);
let next = 0;
let loaded: Promise<void> | undefined;
function load() {
  return (loaded ??= Store.getItemAsync(slot)
    .then((value) => {
      if (value) {
        const saved = JSON.parse(value);
        if (Number.isSafeInteger(saved.next) && saved.next <= Date.now() + interval)
          next = saved.next;
        set({ auto: saved.auto !== false });
      }
    })
    .catch(() => set({ auto: false })));
}
function save(auto: boolean) {
  return Store.setItemAsync(slot, JSON.stringify({ next, auto }));
}
export async function changeAuto(auto: boolean) {
  await load();
  if (state.saving || busy) return;
  set({ saving: true });
  try {
    await save(auto);
    set({ auto });
  } catch {
    set({ phase: "error" });
  } finally {
    set({ saving: false });
    schedule();
  }
}
let busy = false;
function canCheckAutomatically() {
  return (
    state.auto &&
    AppState.currentState === "active" &&
    state.phase !== "ready" &&
    state.phase !== "permission"
  );
}
export async function updateMobile(background = false) {
  if (!native) return;
  await load();
  if (busy || state.saving) return;
  if (background && (!canCheckAutomatically() || Date.now() < next)) {
    schedule();
    return;
  }
  busy = true;
  try {
    const target = state.target;
    if (!background && target && state.phase === "available") {
      set({ phase: "downloading" });
      if (!(await native.prepare(target.tag, target.bytes, target.sha256, target.versionCode)))
        throw Error("Invalid APK");
      set({ phase: "ready" });
    } else if (!background && target && (state.phase === "ready" || state.phase === "permission")) {
      set({ phase: "installing" });
      const allowed = await native.install(target.bytes, target.sha256, target.versionCode);
      set({ phase: allowed ? "ready" : "permission" });
    } else {
      set({ phase: "checking", target: undefined });
      const { android } = await verifyRelease(await native.feed(), (payload, signature) =>
        native.verify(payload, signature, signingPublicKey),
      );
      next = Date.now() + interval;
      await save(state.auto).catch(() => {});
      if (android.versionCode > expo.android.versionCode)
        set({ phase: "available", target: android });
      else set({ phase: "latest" });
    }
  } catch {
    next = Date.now() + 3600000;
    await save(state.auto).catch(() => {});
    set({ phase: "error", target: undefined });
  } finally {
    busy = false;
    schedule();
  }
}
let started = false;
let timer: ReturnType<typeof setTimeout> | undefined;
function schedule() {
  if (!started) return;
  clearTimeout(timer);
  if (busy || state.saving || !canCheckAutomatically()) return;
  timer = setTimeout(() => void updateMobile(true), Math.max(60000, next - Date.now()));
}
export function startUpdateChecks() {
  if (!native || __DEV__ || started) return;
  started = true;
  void load().then(schedule);
  AppState.addEventListener("change", schedule);
}
export async function showReleases() {
  await Linking.openURL(`${releases}/latest`);
}
