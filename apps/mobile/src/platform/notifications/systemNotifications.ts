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
import { notificationMessagesFor } from "./notifications";
import { sameBinding } from "../../infrastructure/relay/relayBinding";
import {
  iosAlertOwnsDelivery,
  pushProject,
  pushTask,
  registerPush,
  type PushRegistration,
} from "./pushRegistration";

const isIOS = Platform.OS === "ios";
export const notificationsMessages = notificationMessagesFor(isIOS);
export const bindingSlot = "codexbun.binding.v1";
const preference = "codexbun.backgroundResponses.v1";
const pendingRevoke = "codexbun.notificationPushRevoke.v1";
export const responseTask = "codexbun-response-sync";
export { pushTask };
const channel = "desktop-responses";
const nativeApp =
  (Platform.OS === "android" || isIOS) && Constants.executionEnvironment !== "storeClient";
const taskManagerSupported = nativeApp && !!requireOptionalNativeModule("ExpoTaskManager");
const hasBackgroundPolling =
  taskManagerSupported && !!requireOptionalNativeModule("ExpoBackgroundTask");
export const supported = isIOS
  ? nativeApp &&
    !!requireOptionalNativeModule("ExpoNotificationPermissionsModule") &&
    !!requireOptionalNativeModule("ExpoNotificationScheduler")
  : hasBackgroundPolling;
export const backgroundPollingSupported = supported && hasBackgroundPolling;
export const pushWakeSupported = !isIOS && supported;
type Saved = PushRegistration & { instance: string; latest: number; push?: NotificationPushStatus };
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
    if (await canNotify({ refreshLabel: true })) return true;
    await stop(owner);
    return false;
  });
}
async function canNotify({ refreshLabel = false } = {}) {
  const n = await import("expo-notifications");
  const permissions = await n.getPermissionsAsync();
  if (isIOS) return canNotifyOnIOS(n, permissions);
  const systemChannel = await n.getNotificationChannelAsync(channel);
  if (!permissions.granted || systemChannel?.importance === n.AndroidImportance.NONE) return false;
  if (
    refreshLabel &&
    systemChannel &&
    systemChannel.name !== notificationsMessages.channelName &&
    systemChannel.importance !== n.AndroidImportance.UNSPECIFIED
  ) {
    try {
      await n.setNotificationChannelAsync(channel, {
        name: notificationsMessages.channelName,
        importance: systemChannel.importance,
      });
    } catch {
      // A label refresh must not disable an existing delivery channel.
    }
  }
  return true;
}
function canNotifyOnIOS(
  n: typeof import("expo-notifications"),
  permissions: import("expo-notifications").NotificationPermissionsStatus,
) {
  return permissions.granted || permissions.ios?.status === n.IosAuthorizationStatus.PROVISIONAL;
}
async function requestNotificationPermission() {
  const n = await import("expo-notifications");
  if (isIOS) {
    const permissions = await n.getPermissionsAsync();
    if (canNotifyOnIOS(n, permissions)) return;
    if (
      permissions.canAskAgain &&
      canNotifyOnIOS(n, await n.requestPermissionsAsync({ ios: { allowAlert: true } }))
    )
      return;
  } else {
    await n.setNotificationChannelAsync(channel, {
      name: notificationsMessages.channelName,
      importance: n.AndroidImportance.HIGH,
      lockscreenVisibility: n.AndroidNotificationVisibility.PRIVATE,
    });
    if ((await n.requestPermissionsAsync()).granted && (await canNotify())) return;
  }
  throw Error(notificationsMessages.permissionRequired);
}
async function feed(owner: Binding) {
  const result = await request<unknown>(owner, "/v1/notifications");
  if (!isResponseFeed(result)) throw Error(notificationsMessages.invalidFeed);
  return result;
}
async function unregister() {
  if (!backgroundPollingSupported) return;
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
  const hasPush =
    !!pushProject(isIOS) || (isIOS && (await saved(owner))?.iosAlertRegistered === true);
  await Store.deleteItemAsync(preference);
  try {
    if (hasPush) {
      if (!revoked) await Store.setItemAsync(pendingRevoke, JSON.stringify(owner));
      if (pushWakeSupported) {
        const tasks = await import("expo-task-manager");
        if (await tasks.isTaskRegisteredAsync(pushTask))
          await (await import("expo-notifications")).unregisterTaskAsync(pushTask);
      }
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
  if (pushWakeSupported && isPushWake(payload)) await syncNotifications();
}

export function refreshNotificationPush(
  owner: Binding,
  devicePushToken?: import("expo-notifications").DevicePushToken,
) {
  return serialize(async () => {
    const state = await saved(owner);
    if (!supported || !state || !(await canNotify()) || !sameBinding(await current(), owner))
      return;
    state.push = await registerPush(state, isIOS, current, devicePushToken);
    await Store.setItemAsync(preference, JSON.stringify(state));
    return state.push;
  });
}
export async function backgroundNotificationAvailability() {
  if (
    !backgroundPollingSupported ||
    !(await (await import("expo-task-manager")).isAvailableAsync())
  )
    return "unsupported" as const;
  const background = await import("expo-background-task");
  return (await background.getStatusAsync()) === background.BackgroundTaskStatus.Available
    ? ("available" as const)
    : ("restricted" as const);
}

async function registerBackgroundPolling(
  availability?: "available" | "restricted" | "unsupported",
) {
  if ((availability ?? (await backgroundNotificationAvailability())) !== "available") return false;
  await (
    await import("expo-background-task")
  ).registerTaskAsync(responseTask, {
    minimumInterval: 15,
  });
  return true;
}

export function enableNotifications(owner: Binding) {
  return serialize(async () => {
    if (!supported) throw Error(notificationsMessages.buildRequired);
    const availability = isIOS ? undefined : await backgroundNotificationAvailability();
    await requestNotificationPermission();
    const snapshot = await feed(owner);
    if (!sameBinding(await current(), owner)) throw Error(notificationsMessages.bindingChanged);
    // Visible iOS alerts do not depend on the optional BGTaskScheduler polling task.
    const polling = isIOS
      ? await registerBackgroundPolling().catch(() => false)
      : await registerBackgroundPolling(availability);
    try {
      const state: Saved = { owner, instance: snapshot.instance, latest: snapshot.latest };
      await Store.setItemAsync(preference, JSON.stringify(state));
      await Store.deleteItemAsync(pendingRevoke);
      state.push = await registerPush(state, isIOS, current);
      const pushRegistered = isIOS
        ? state.iosAlertRegistered === true
        : ["registered", "accepted"].includes(state.push);
      if (!polling && !pushRegistered) throw Error(notificationsMessages.noDeliveryMethod);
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
    if (isIOS && fresh.length && (await iosAlertOwnsDelivery(state))) {
      // APNs presents the generic alert. Consume these events without posting local copies.
      if (!sameBinding(await current(), owner)) return false;
      await Store.setItemAsync(preference, JSON.stringify({ ...state, latest: snapshot.latest }));
      return true;
    }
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
          trigger: isIOS ? null : { channelId: channel },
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
