import Constants from "expo-constants";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import {
  notificationPushPath,
  type NotificationPushStatus,
} from "@codexbun/mobile-protocol/notifications";
import { request, RequestError } from "../../infrastructure/relay/request";
import { sameBinding } from "../../infrastructure/relay/relayBinding";

export const pushTask = "codexbun-push-wake";
export type PushRegistration = { owner: Binding; iosAlertRegistered?: boolean };
type PushReply = { status: NotificationPushStatus; iosAlert?: "available" | "registered" };

export function pushProject(isIOS: boolean) {
  const extra = Constants.expoConfig?.extra;
  if (isIOS ? extra?.iosPushEnabled !== true : extra?.androidPushEnabled === false) return;
  return Constants.easConfig?.projectId ?? extra?.eas?.projectId;
}

function pushRouteUnavailable(error: unknown) {
  return error instanceof RequestError && [404, 405, 426].includes(error.status);
}

function saveIosAlertOwnership(state: PushRegistration, reply: PushReply) {
  state.iosAlertRegistered = reply.iosAlert === "registered";
  return state.iosAlertRegistered || reply.iosAlert === "available";
}

export async function iosAlertOwnsDelivery(state: PushRegistration) {
  if (state.iosAlertRegistered === false) return false;
  if (!pushProject(true) && state.iosAlertRegistered !== true) return false;
  try {
    const reply = await request<PushReply>(state.owner, notificationPushPath);
    saveIosAlertOwnership(state, reply);
  } catch (error) {
    if (pushRouteUnavailable(error)) state.iosAlertRegistered = false;
    // Keep known ownership while the relay is unreachable; it may already have sent an alert.
  }
  return state.iosAlertRegistered === true;
}

export async function registerPush(
  state: PushRegistration,
  isIOS: boolean,
  currentBinding: () => Promise<Binding | null>,
  devicePushToken?: import("expo-notifications").DevicePushToken,
) {
  const projectId = pushProject(isIOS);
  if (!projectId) return "unconfigured" as const;
  try {
    const relay = await request<PushReply>(state.owner, notificationPushPath);
    // A legacy server can accept the token but cannot deliver a visible iOS alert.
    if (isIOS && !saveIosAlertOwnership(state, relay)) return "unconfigured";
    if (relay.status === "unconfigured") return relay.status;
    const n = await import("expo-notifications");
    if (!isIOS) await n.registerTaskAsync(pushTask);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const token = await Promise.race([
      n.getExpoPushTokenAsync({ projectId, devicePushToken }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error("Push registration timed out")), 8000);
      }),
    ]).finally(() => clearTimeout(timeout));
    if (!sameBinding(await currentBinding(), state.owner)) return "unregistered";
    // If the POST reply is lost, reconcile ownership on the next sync.
    if (isIOS && !state.iosAlertRegistered) delete state.iosAlertRegistered;
    const reply = await request<PushReply>(state.owner, notificationPushPath, {
      token: token.data,
      ...(isIOS && { platform: "ios" }),
    });
    if (isIOS && !saveIosAlertOwnership(state, reply)) return "unconfigured";
    return reply.status;
  } catch (e) {
    if (pushRouteUnavailable(e)) {
      if (isIOS) state.iosAlertRegistered = false;
      return "unconfigured";
    }
    return "provider-error" as const;
  }
}
