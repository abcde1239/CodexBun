import { notificationTitle } from "@codexbun/presentation/locale";
import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Store from "expo-secure-store";
import { requireOptionalNativeModule } from "expo";
import { readBinding, type Binding } from "@codexbun/mobile-protocol/pairing";
import {
  isResponseFeed,
  notificationPushPath,
  notificationWake,
  type NotificationPushStatus,
} from "@codexbun/mobile-protocol/notifications";
import { request, RequestError } from "../../infrastructure/relay/request";
import { notificationsMessages } from "./notifications";
import { sameBinding } from "../../infrastructure/relay/relayBinding";

export const bindingSlot = "codexbun.binding.v1";
const preference = "codexbun.backgroundResponses.v1";
const pendingRevoke = "codexbun.notificationPushRevoke.v1";
export const responseTask = "codexbun-response-sync";
export const pushTask = "codexbun-push-wake";
const channel = "desktop-responses";
const pushProject = () =>
  Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
export const supported =
  Platform.OS === "android" &&
  Constants.executionEnvironment !== "storeClient" &&
  !!requireOptionalNativeModule("ExpoBackgroundTask") &&
  !!requireOptionalNativeModule("ExpoTaskManager");
type Saved = { owner: Binding; instance: string; latest: number; push?: NotificationPushStatus };
const current = async () => readBinding(await Store.getItemAsync(bindingSlot));
let queue = Promise.resolve();
function serialize<T>(work: () => Promise<T>) {
  const result = queue.then(work);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}
async function saved(owner: Binding) {
  const raw = await Store.getItemAsync(preference);
  if (!raw) return;
  const state: Saved = JSON.parse(raw);
  if (state.owner && sameBinding(state.owner, owner) && Number.isSafeInteger(state.latest))
    return state;
}
export async function notificationsEnabled(owner: Binding) {
  if (!supported) return false;
  return serialize(async () => {
    if (!(await saved(owner))) {
      await retryPushRevoke(owner);
      return false;
    }
    if (await canNotify()) return true;
    await stop(owner);
    return false;
  });
}
async function canNotify() {
  const n = await import("expo-notifications");
  const permissions = await n.getPermissionsAsync();
  const systemChannel = await n.getNotificationChannelAsync(channel);
  return permissions.granted && systemChannel?.importance !== n.AndroidImportance.NONE;
}
async function feed(owner: Binding) {
  const result = await request<unknown>(owner, "/v1/notifications");
  if (!isResponseFeed(result)) throw Error(notificationsMessages.invalidFeed);
  return result;
}
async function unregister() {
  if (!supported) return;
  const tasks = await import("expo-task-manager");
  if (await tasks.isTaskRegisteredAsync(responseTask))
    await (await import("expo-background-task")).unregisterTaskAsync(responseTask);
}
export function disableNotifications(owner: Binding) {
  return serialize(async () => {
    if (await saved(owner)) await stop(owner);
    else await retryPushRevoke(owner);
  });
}
async function stop(owner: Binding, revoked = false) {
  await Store.deleteItemAsync(preference);
  const hasPush = !!pushProject();
  try {
    if (hasPush) {
      if (!revoked) await Store.setItemAsync(pendingRevoke, JSON.stringify(owner));
      const tasks = await import("expo-task-manager");
      if (await tasks.isTaskRegisteredAsync(pushTask))
        await (await import("expo-notifications")).unregisterTaskAsync(pushTask);
    }
  } finally {
    // A native teardown failure must not skip the other delivery channels.
    try {
      await unregister();
    } finally {
      if (hasPush && !revoked) await retryPushRevoke(owner);
    }
  }
}

async function retryPushRevoke(owner: Binding) {
  if (!sameBinding(readBinding(await Store.getItemAsync(pendingRevoke)), owner)) return;
  try {
    const reply = await request<{ status?: unknown } | null>(owner, notificationPushPath, {
      token: null,
    });
    if (reply?.status !== "unregistered" && reply?.status !== "unconfigured") return;
  } catch (error) {
    if (!(error instanceof RequestError && error.status === 403 && error.fromPairingService))
      return;
  }
  await Store.deleteItemAsync(pendingRevoke);
}

function isPushWake(payload: unknown) {
  const data = (payload as { data?: { kind?: string; dataString?: string } } | null)?.data;
  if (data?.kind === notificationWake) return true;
  try {
    return !!data?.dataString && JSON.parse(data.dataString)?.kind === notificationWake;
  } catch {
    return false;
  }
}

export async function syncNotificationWake(payload: unknown) {
  if (isPushWake(payload)) await syncNotifications();
}

async function registerPush(
  owner: Binding,
  devicePushToken?: import("expo-notifications").DevicePushToken,
) {
  const projectId = pushProject();
  if (!projectId) return "unconfigured" as const;
  try {
    const relay = await request<{ status: NotificationPushStatus }>(owner, notificationPushPath);
    if (relay.status === "unconfigured") return relay.status;
    const n = await import("expo-notifications");
    await n.registerTaskAsync(pushTask);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const token = await Promise.race([
      n.getExpoPushTokenAsync({ projectId, devicePushToken }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error("Push registration timed out")), 8000);
      }),
    ]).finally(() => clearTimeout(timeout));
    if (!sameBinding(await current(), owner)) return "unregistered";
    const { status } = await request<{ status: NotificationPushStatus }>(
      owner,
      notificationPushPath,
      {
        token: token.data,
      },
    );
    return status;
  } catch (e) {
    if (e instanceof RequestError && [404, 405, 426].includes(e.status)) return "unconfigured";
    return "provider-error" as const;
  }
}

export function refreshNotificationPush(
  owner: Binding,
  devicePushToken?: import("expo-notifications").DevicePushToken,
) {
  return serialize(async () => {
    const state = await saved(owner);
    if (!state || !(await canNotify()) || !sameBinding(await current(), owner)) return;
    state.push = await registerPush(owner, devicePushToken);
    await Store.setItemAsync(preference, JSON.stringify(state));
    return state.push;
  });
}
export async function backgroundNotificationAvailability() {
  if (!supported || !(await (await import("expo-task-manager")).isAvailableAsync()))
    return "unsupported" as const;
  const background = await import("expo-background-task");
  return (await background.getStatusAsync()) === background.BackgroundTaskStatus.Available
    ? ("available" as const)
    : ("restricted" as const);
}

export function enableNotifications(owner: Binding) {
  return serialize(async () => {
    const availability = await backgroundNotificationAvailability();
    if (!supported) throw Error(notificationsMessages.androidBuildRequired);
    const notifications = await import("expo-notifications");
    const background = await import("expo-background-task");
    await notifications.setNotificationChannelAsync(channel, {
      name: notificationsMessages.channelName,
      importance: notifications.AndroidImportance.HIGH,
      lockscreenVisibility: notifications.AndroidNotificationVisibility.PRIVATE,
    });
    if (!(await notifications.requestPermissionsAsync()).granted || !(await canNotify()))
      throw Error(notificationsMessages.androidPermissionRequired);
    const snapshot = await feed(owner);
    if (!sameBinding(await current(), owner)) throw Error(notificationsMessages.bindingChanged);
    if (availability === "available")
      await background.registerTaskAsync(responseTask, { minimumInterval: 15 });
    try {
      const state: Saved = { owner, instance: snapshot.instance, latest: snapshot.latest };
      await Store.setItemAsync(preference, JSON.stringify(state));
      await Store.deleteItemAsync(pendingRevoke);
      state.push = await registerPush(owner);
      if (availability !== "available" && !["registered", "accepted"].includes(state.push))
        throw Error(notificationsMessages.noDeliveryMethod);
      await Store.setItemAsync(preference, JSON.stringify(state));
      return state.push;
    } catch (error) {
      await stop(owner);
      throw error;
    }
  });
}
export function syncNotifications() {
  return serialize(async () => {
    const owner = await current();
    if (!owner) return false;
    const state = await saved(owner);
    if (!state) return false;
    if (!(await canNotify())) {
      await stop(owner);
      return false;
    }
    let snapshot;
    try {
      snapshot = await feed(owner);
    } catch (e) {
      if (!(e instanceof RequestError) || ![401, 403].includes(e.status)) throw e;
      try {
        await request(owner, "/v1/host");
      } catch (error) {
        if (!(error instanceof RequestError && error.status === 403 && error.fromPairingService))
          throw error;
        if (!sameBinding(await current(), owner)) return false;
        await stop(owner, true);
        return false;
      }
      // A valid binding can still have project sharing paused.
      return true;
    }
    if (!sameBinding(await current(), owner)) return false;
    const restarted = snapshot.instance !== state.instance;
    if (restarted) {
      state.instance = snapshot.instance;
      state.latest = 0;
    }
    const fresh = snapshot.events.filter((e) => e.sequence > state.latest);
    if (fresh.length) {
      const n = await import("expo-notifications");
      for (const event of fresh) {
        if (!sameBinding(await current(), owner)) return false;
        await n.scheduleNotificationAsync({
          identifier: responseTask + "-" + snapshot.instance + "-" + event.sequence,
          content: {
            title: "CodexBun",
            body: notificationTitle(event.status, event.subagent),
          },
          trigger: { channelId: channel },
        });
        state.latest = event.sequence;
        await Store.setItemAsync(preference, JSON.stringify(state));
      }
    }
    if (state.latest < snapshot.latest || (restarted && !fresh.length))
      await Store.setItemAsync(preference, JSON.stringify({ ...state, latest: snapshot.latest }));
    return true;
  });
}
