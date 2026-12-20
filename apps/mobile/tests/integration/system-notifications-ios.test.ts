import { beforeEach, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  missingModules: new Set<string>(),
  tasks: new Set<string>(),
  expo: {
    executionEnvironment: "standalone",
    easConfig: { projectId: "fixture-project" },
    expoConfig: { extra: {} as { iosPushEnabled?: boolean } },
  },
  getPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  getChannel: vi.fn(),
  setChannel: vi.fn(),
  getBackgroundStatus: vi.fn(),
  registerPolling: vi.fn(),
  unregisterPolling: vi.fn(),
  registerWake: vi.fn(),
  unregisterWake: vi.fn(),
  getExpoToken: vi.fn(),
  schedule: vi.fn(),
  request: vi.fn(),
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) => (fixture.missingModules.has(name) ? null : {}),
}));
vi.mock("expo-constants", () => ({ default: fixture.expo }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => fixture.disk.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => fixture.disk.set(key, value),
  deleteItemAsync: async (key: string) => fixture.disk.delete(key),
}));
vi.mock("expo-task-manager", () => ({
  isAvailableAsync: async () => true,
  isTaskRegisteredAsync: async (name: string) => fixture.tasks.has(name),
}));
vi.mock("expo-background-task", () => ({
  BackgroundTaskStatus: { Available: 2 },
  getStatusAsync: fixture.getBackgroundStatus,
  registerTaskAsync: fixture.registerPolling,
  unregisterTaskAsync: fixture.unregisterPolling,
}));
vi.mock("expo-notifications", () => ({
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  getPermissionsAsync: fixture.getPermissions,
  requestPermissionsAsync: fixture.requestPermissions,
  getNotificationChannelAsync: fixture.getChannel,
  setNotificationChannelAsync: fixture.setChannel,
  registerTaskAsync: fixture.registerWake,
  unregisterTaskAsync: fixture.unregisterWake,
  getExpoPushTokenAsync: fixture.getExpoToken,
  scheduleNotificationAsync: fixture.schedule,
}));
vi.mock(import("../../src/infrastructure/relay/request"), async (importOriginal) => ({
  ...(await importOriginal()),
  request: fixture.request,
}));

const owner = { origin: "https://host.example", token: "a".repeat(43) };
const instance = "1a000000-1000-4000-8000-000000000000";
const expoToken = "ExpoPushToken[fixture-destination]";
const wakeKind = "codexbun-notification-sync";
let latest: number;
let iosAlert: "available" | "registered" | undefined;
let providerError: boolean;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  fixture.disk.clear();
  fixture.disk.set("codexbun.binding.v1", JSON.stringify(owner));
  fixture.missingModules.clear();
  fixture.tasks.clear();
  fixture.expo.executionEnvironment = "standalone";
  fixture.expo.expoConfig.extra.iosPushEnabled = true;
  latest = 0;
  iosAlert = "available";
  providerError = false;
  fixture.getPermissions.mockResolvedValue({ granted: false, canAskAgain: true });
  fixture.requestPermissions.mockResolvedValue({ granted: true });
  fixture.getBackgroundStatus.mockResolvedValue(2);
  fixture.registerWake.mockImplementation(async (name: string) => fixture.tasks.add(name));
  fixture.registerPolling.mockImplementation(async (name: string) => fixture.tasks.add(name));
  fixture.getExpoToken.mockResolvedValue({ data: expoToken });
  fixture.request.mockImplementation(async (_owner, path, body) => {
    if (path.endsWith("/push")) {
      if (body?.token === null) iosAlert = "available";
      else if (body?.token && iosAlert) iosAlert = "registered";
      return {
        status: providerError
          ? "provider-error"
          : iosAlert === "available"
            ? "unregistered"
            : "registered",
        ...(iosAlert && { iosAlert }),
      };
    }
    return {
      instance,
      latest,
      events: Array.from({ length: latest }, (_, i) => ({ sequence: i + 1, status: "completed" })),
    };
  });
});

it("requests only iOS alert permission and enables Expo alerts without Task Manager", async () => {
  fixture.missingModules.add("ExpoTaskManager");
  fixture.missingModules.add("ExpoBackgroundNotificationTasksModule");
  const n = await import("../../src/platform/notifications/systemNotifications");
  expect(n.supported).toBe(true);
  expect(n.backgroundPollingSupported).toBe(false);
  expect(n.pushWakeSupported).toBe(false);
  await expect(n.backgroundNotificationAvailability()).resolves.toBe("unsupported");
  expect(fixture.getPermissions).not.toHaveBeenCalled();
  expect(fixture.requestPermissions).not.toHaveBeenCalled();

  await expect(n.enableNotifications(owner)).resolves.toBe("registered");
  expect(fixture.requestPermissions).toHaveBeenCalledExactlyOnceWith({ ios: { allowAlert: true } });
  expect(fixture.getChannel).not.toHaveBeenCalled();
  expect(fixture.setChannel).not.toHaveBeenCalled();
  expect(fixture.getBackgroundStatus).not.toHaveBeenCalled();
  expect(fixture.registerPolling).not.toHaveBeenCalled();
  expect(fixture.registerWake).not.toHaveBeenCalled();
  expect(fixture.getExpoToken).toHaveBeenCalledExactlyOnceWith({
    projectId: "fixture-project",
    devicePushToken: undefined,
  });
  expect(fixture.request).toHaveBeenLastCalledWith(owner, "/v1/notifications/push", {
    token: expoToken,
    platform: "ios",
  });

  const nativeToken = { type: "ios", data: "fixture-native-token" } as const;
  fixture.getPermissions.mockResolvedValue({ granted: true });
  await expect(n.refreshNotificationPush(owner, nativeToken)).resolves.toBe("registered");
  expect(fixture.getExpoToken).toHaveBeenLastCalledWith({
    projectId: "fixture-project",
    devicePushToken: nativeToken,
  });

  await n.disableNotifications(owner);
  expect(fixture.unregisterWake).not.toHaveBeenCalled();
  expect(fixture.unregisterPolling).not.toHaveBeenCalled();
  expect(fixture.request).toHaveBeenLastCalledWith(owner, "/v1/notifications/push", {
    token: null,
  });
  await expect(n.notificationsEnabled(owner)).resolves.toBe(false);
});

it("ignores silent wakes and advances the cursor while the relay owns visible iOS alerts", async () => {
  fixture.getPermissions.mockResolvedValue({ granted: false, ios: { status: 3 } });
  fixture.registerPolling.mockRejectedValueOnce(Error("native scheduler not configured"));
  const n = await import("../../src/platform/notifications/systemNotifications");
  await expect(n.enableNotifications(owner)).resolves.toBe("registered");
  await expect(n.notificationsEnabled(owner)).resolves.toBe(true);
  expect(fixture.requestPermissions).not.toHaveBeenCalled();
  expect(fixture.registerPolling).toHaveBeenCalledExactlyOnceWith(n.responseTask, {
    minimumInterval: 15,
  });

  latest = 1;
  fixture.request.mockClear();
  await n.syncNotificationWake({ data: { kind: wakeKind }, notification: null });
  expect(fixture.request).not.toHaveBeenCalled();
  await expect(n.syncNotifications()).resolves.toBe(true);

  providerError = true;
  latest = 2;
  // The relay may retry a provider error. Do not race it with a local copy.
  await expect(n.syncNotifications()).resolves.toBe(true);
  expect(fixture.schedule).not.toHaveBeenCalled();
  providerError = false;
  iosAlert = "available";
  latest = 3;
  await expect(n.syncNotifications()).resolves.toBe(true);
  expect(fixture.schedule).toHaveBeenCalledExactlyOnceWith({
    identifier: n.responseTask + "-" + instance + "-3",
    content: { title: "CodexBun", body: expect.any(String) },
    trigger: null,
  });
});

it("does not register either delivery path if iOS notification permission is denied", async () => {
  fixture.getPermissions.mockResolvedValue({
    granted: false,
    canAskAgain: false,
    ios: { status: 1 },
  });
  const n = await import("../../src/platform/notifications/systemNotifications");
  await expect(n.enableNotifications(owner)).rejects.toThrow("iOS 系统设置");
  expect(fixture.requestPermissions).not.toHaveBeenCalled();
  expect(fixture.getBackgroundStatus).not.toHaveBeenCalled();
  expect(fixture.registerPolling).not.toHaveBeenCalled();
  expect(fixture.registerWake).not.toHaveBeenCalled();
  expect(fixture.request).not.toHaveBeenCalled();
});

it("uses iOS periodic checks when push registration fails, but rolls back when neither path works", async () => {
  fixture.getPermissions.mockResolvedValue({ granted: true });
  const n = await import("../../src/platform/notifications/systemNotifications");
  fixture.getExpoToken.mockRejectedValue(Error("could not get an Expo push token"));
  await expect(n.enableNotifications(owner)).resolves.toBe("provider-error");
  await expect(n.notificationsEnabled(owner)).resolves.toBe(true);
  latest = 1;
  await expect(n.syncNotifications()).resolves.toBe(true);
  expect(fixture.schedule).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ trigger: null }),
  );
  await n.disableNotifications(owner);
  expect(fixture.unregisterPolling).toHaveBeenCalledExactlyOnceWith(n.responseTask);
  fixture.tasks.clear();

  fixture.getBackgroundStatus.mockResolvedValue(1);
  await expect(n.enableNotifications(owner)).rejects.toThrow("iOS 后台检查也不可用");
  await expect(n.notificationsEnabled(owner)).resolves.toBe(false);
});

it("leaves notification support disabled in Expo Go", async () => {
  fixture.expo.executionEnvironment = "storeClient";
  const n = await import("../../src/platform/notifications/systemNotifications");
  expect(n.supported).toBe(false);
  expect(n.pushWakeSupported).toBe(false);
  await expect(n.enableNotifications(owner)).rejects.toThrow("CodexBun iOS");
  expect(fixture.getPermissions).not.toHaveBeenCalled();
});

it.each([false, undefined])(
  "does not reuse an EAS project ID when iosPushEnabled is %s",
  async (enabled) => {
    fixture.expo.expoConfig.extra.iosPushEnabled = enabled;
    fixture.getPermissions.mockResolvedValue({ granted: true });
    const n = await import("../../src/platform/notifications/systemNotifications");
    await expect(n.enableNotifications(owner)).resolves.toBe("unconfigured");
    expect(fixture.registerPolling).toHaveBeenCalledOnce();
    expect(fixture.registerWake).not.toHaveBeenCalled();
    expect(fixture.getExpoToken).not.toHaveBeenCalled();
    expect(fixture.request).toHaveBeenCalledExactlyOnceWith(owner, "/v1/notifications");
  },
);

it("falls back to polling on an older relay and does not register a silent iOS destination", async () => {
  iosAlert = undefined;
  fixture.getPermissions.mockResolvedValue({ granted: true });
  const n = await import("../../src/platform/notifications/systemNotifications");
  await expect(n.enableNotifications(owner)).resolves.toBe("unconfigured");
  expect(fixture.getExpoToken).not.toHaveBeenCalled();
  expect(fixture.request.mock.calls.filter(([, path]) => path.endsWith("/push"))).toEqual([
    [owner, "/v1/notifications/push"],
  ]);
  latest = 1;
  await n.syncNotifications();
  await n.syncNotifications();
  expect(fixture.schedule).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ trigger: null }),
  );
});
