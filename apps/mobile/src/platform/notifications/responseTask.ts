import {
  syncNotificationWake,
  supported,
  pushTask,
  responseTask,
  syncNotifications,
} from "./systemNotifications";
// Expo loads this entry point for WorkManager and data-only push wakes.
if (supported) {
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
  const notifications: typeof import("expo-notifications") = require("expo-notifications");
  manager.defineTask<import("expo-notifications").NotificationTaskPayload>(
    pushTask,
    async ({ data, error }) => {
      if (!error) await syncNotificationWake(data);
    },
  );
  notifications.setNotificationHandler({
    handleNotification: async ({ request }) => ({
      shouldShowBanner: !!(request.content.title || request.content.body),
      shouldShowList: !!(request.content.title || request.content.body),
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}
