import {
  backgroundPollingSupported,
  pushWakeSupported,
  syncNotificationWake,
  supported,
  pushTask,
  responseTask,
  syncNotifications,
} from "./systemNotifications";
// Expo loads this entry point for periodic polling and Android data-only push wakes.
if (backgroundPollingSupported) {
  const manager: typeof import("expo-task-manager") = require("expo-task-manager");
  manager.defineTask(responseTask, async () => {
    const { BackgroundTaskResult } = await import("expo-background-task");
    try {
      await syncNotifications();
      return BackgroundTaskResult.Success;
    } catch {
      return BackgroundTaskResult.Failed;
    }
  });
}
if (pushWakeSupported) {
  const manager: typeof import("expo-task-manager") = require("expo-task-manager");
  manager.defineTask<import("expo-notifications").NotificationTaskPayload>(
    pushTask,
    async ({ data, error }) => {
      if (!error) await syncNotificationWake(data);
    },
  );
}
if (supported) {
  const notifications: typeof import("expo-notifications") = require("expo-notifications");
  notifications.setNotificationHandler({
    handleNotification: async ({ request }) => ({
      shouldShowBanner: !!(request.content.title || request.content.body),
      shouldShowList: !!(request.content.title || request.content.body),
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}
