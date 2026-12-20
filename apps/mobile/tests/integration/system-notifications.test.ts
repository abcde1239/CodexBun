import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  bindingSlot,
  backgroundNotificationAvailability,
  disableNotifications,
  enableNotifications,
  notificationsEnabled,
  refreshNotificationPush,
  syncNotificationWake,
  syncNotifications,
} from "../../src/platform/notifications/systemNotifications.ts";
const {
  disk,
  schedule,
  unregister,
  ask,
  status,
  register,
  expo,
  pushRegister,
  pushUnregister,
  pushToken,
} = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  schedule: vi.fn(),
  unregister: vi.fn(),
  register: vi.fn(),
  status: vi.fn(async () => 2),
  ask: vi.fn(async () => ({ granted: true })),
  expo: {
    executionEnvironment: "standalone",
    easConfig: undefined as { projectId: string } | undefined,
    expoConfig: { extra: {} as { androidPushEnabled?: boolean } },
  },
  pushRegister: vi.fn(),
  pushUnregister: vi.fn(),
  pushToken: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
type LanEvent =
  | { id: number; type: "response"; status: number; headers: [string, string][]; body: string }
  | { id: number; type: "error" };
const lan = vi.hoisted(() => {
  let listener: ((event: LanEvent) => void) | undefined;
  return {
    startRequest:
      vi.fn<
        (
          id: number,
          url: string,
          pin: string,
          method: string,
          headers: Record<string, string>,
          body: string | null,
        ) => boolean
      >(),
    cancelRequest: vi.fn(),
    addListener: (_name: string, handler: (event: LanEvent) => void) => {
      listener = handler;
      return {
        remove: () => {
          listener = undefined;
        },
      };
    },
    emit: (event: LanEvent) => listener?.(event),
  };
});
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) => (name === "CodexBunLan" ? lan : {}),
}));
vi.mock("../../src/platform/lan/lanClient", () =>
  vi.importActual("../../src/platform/lan/lanClient.native"),
);
vi.mock("expo-constants", () => ({ default: expo }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => disk.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => disk.set(k, v),
  deleteItemAsync: async (k: string) => disk.delete(k),
}));
vi.mock("expo-task-manager", () => ({
  isAvailableAsync: async () => true,
  isTaskRegisteredAsync: async () => true,
}));
vi.mock("expo-background-task", () => ({
  BackgroundTaskStatus: { Available: 2 },
  getStatusAsync: status,
  registerTaskAsync: register,
  unregisterTaskAsync: unregister,
}));
vi.mock("expo-notifications", () => ({
  requestPermissionsAsync: ask,
  getPermissionsAsync: async () => ({ granted: true }),
  getNotificationChannelAsync: async () => ({ name: "Desktop responses", importance: 3 }),
  AndroidImportance: { HIGH: 4, NONE: 0 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  registerTaskAsync: pushRegister,
  unregisterTaskAsync: pushUnregister,
  getExpoPushTokenAsync: pushToken,
  setNotificationChannelAsync: vi.fn(),
  scheduleNotificationAsync: schedule,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  disk.clear();
  expo.easConfig = undefined;
  delete expo.expoConfig.extra.androidPushEnabled;
});

it("registers the wake task, rotates Expo destinations, and shares one local cursor across wake and polling", async () => {
  const owner = { token: "a".repeat(43), origin: "https://host.example" };
  const instance = crypto.randomUUID();
  const initial = "ExpoPushToken[" + "a".repeat(22) + "]";
  const rotated = "ExpoPushToken[" + "b".repeat(22) + "]";
  expo.easConfig = { projectId: "project-fixture" };
  pushToken.mockResolvedValueOnce({ data: initial }).mockResolvedValueOnce({ data: rotated });
  disk.set(bindingSlot, JSON.stringify(owner));
  let latest = 0;
  const destinations: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/push")) {
        if (typeof init.body === "string") destinations.push(JSON.parse(init.body).token);
        return Response.json({ status: "registered" });
      }
      return Response.json({
        instance,
        latest,
        events: latest ? [{ sequence: latest, status: "completed" }] : [],
      });
    }),
  );
  expect(await enableNotifications(owner)).toBe("registered");
  expect(pushRegister).toHaveBeenCalledWith("codexbun-push-wake");
  const native = { type: "android", data: "fixture-fcm-token" } as const;
  await refreshNotificationPush(owner, native);
  expect(pushToken).toHaveBeenLastCalledWith({
    projectId: "project-fixture",
    devicePushToken: native,
  });
  const packet = { data: { dataString: '{"kind":"codexbun-notification-sync"}' } };
  latest = 1;
  await syncNotificationWake({ data: { dataString: "{" } });
  expect(schedule).not.toHaveBeenCalled();
  await Promise.all([syncNotificationWake(packet), syncNotifications()]);
  expect(schedule).toHaveBeenCalledTimes(1);
  await disableNotifications(owner);
  expect(pushUnregister).toHaveBeenCalledWith("codexbun-push-wake");
  expect(destinations).toEqual([initial, rotated, null]);
  latest++;
  expect(await syncNotifications()).toBe(false);
  expect(schedule).toHaveBeenCalledTimes(1);
});
it("resumes a paused notification feed and stops only after a verified binding revocation", async () => {
  const owner = { token: "a".repeat(43), origin: "https://host.example" };
  const instance = crypto.randomUUID();
  let latest = 1;
  const fetchFeed = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(owner.origin + "/v1/notifications");
    expect(new Headers(init.headers).get("X-CodexBun-Notification-Format")).toBe("events");
    return Response.json({
      instance,
      latest,
      events: Array.from({ length: latest }, (_, i) => ({
        sequence: i + 1,
        ...(i === 3 && { subagent: true }),
        status: ["completed", "commandApproval", "fileApproval"][i] ?? "completed",
      })),
    });
  });
  vi.stubGlobal("fetch", fetchFeed);
  disk.set(bindingSlot, JSON.stringify(owner));
  await enableNotifications(owner);
  await syncNotifications();
  expect(schedule).not.toHaveBeenCalled();
  latest = 4;
  schedule.mockResolvedValueOnce("sent").mockRejectedValueOnce(Error("temporary"));
  await expect(syncNotifications()).rejects.toThrow("temporary");
  await Promise.all([syncNotifications(), syncNotifications()]);
  expect(schedule.mock.calls.map(([notice]) => notice.content.body)).toEqual([
    "允许执行这条命令吗？",
    "允许本次文件变更吗？",
    "允许本次文件变更吗？",
    "子代理 · 回复已完成",
  ]);
  expect(schedule.mock.calls[1]).toEqual(schedule.mock.calls[2]);
  fetchFeed
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ host: "PC", permissions: { readProjects: false } }));
  expect(await syncNotifications()).toBe(true);
  const { setNotificationChannelAsync } = await import("expo-notifications");
  vi.mocked(setNotificationChannelAsync).mockRejectedValueOnce(new Error("Unable to rename"));
  expect(await notificationsEnabled(owner)).toBe(true);
  expect(setNotificationChannelAsync).toHaveBeenLastCalledWith("desktop-responses", {
    name: "桌面端响应",
    importance: 3,
  });
  expect(unregister).not.toHaveBeenCalled();
  latest = 5;
  schedule.mockResolvedValueOnce("resumed");
  await syncNotifications();
  expect(schedule).toHaveBeenCalledTimes(5);
  fetchFeed.mockResolvedValueOnce(Response.json({}, { status: 403 })).mockResolvedValueOnce(
    Response.json(
      {},
      {
        status: 403,
        headers: { "X-CodexBun-Instance": instance, "X-CodexBun-Protocol": "1-2" },
      },
    ),
  );
  await syncNotifications();
  expect(await notificationsEnabled(owner)).toBe(false);
  expect(unregister).toHaveBeenCalledOnce();
  fetchFeed.mockClear();
  await syncNotifications();
  expect(fetchFeed).not.toHaveBeenCalled();
});

it("previews Android notification availability without prompting, registration or contacting the desktop", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(backgroundNotificationAvailability()).resolves.toBe("available");
  status.mockResolvedValueOnce(1);
  await expect(backgroundNotificationAvailability()).resolves.toBe("restricted");
  expect(ask).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(disk.size).toBe(0);
});
it("retries a failed relay cleanup when notifications are disabled again", async () => {
  const owner = { token: "a".repeat(43), origin: "https://host.example" };
  const instance = crypto.randomUUID();
  expo.easConfig = { projectId: "project-fixture" };
  pushToken.mockResolvedValueOnce({ data: "ExpoPushToken[" + "a".repeat(22) + "]" });
  disk.set(bindingSlot, JSON.stringify(owner));
  const revoke = vi
    .fn<() => Response>()
    .mockReturnValueOnce(Response.json({}, { status: 503 }))
    .mockReturnValueOnce(Response.json({}, { status: 403 }))
    .mockReturnValueOnce(Response.json({ status: "unregistered" }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/push")) {
      if (typeof init.body === "string" && JSON.parse(init.body).token === null) return revoke();
      return Response.json({ status: "registered" });
    }
    return Response.json({ instance, latest: 0, events: [] });
  });
  await enableNotifications(owner);
  await disableNotifications(owner);
  expect(unregister).toHaveBeenCalledOnce();
  expect(await syncNotifications()).toBe(false);
  await disableNotifications(owner);
  await disableNotifications(owner);
  await disableNotifications(owner);
  expect(revoke).toHaveBeenCalledTimes(3);
});

it("uses the saved LAN pin for notification feed, wake and push lifecycle without inheriting it by origin", async () => {
  const owner = {
    origin: "https://192.168.55.5:8443",
    token: "A".repeat(43),
    lanPin: "fe".repeat(32),
  };
  const instance = crypto.randomUUID();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expo.easConfig = { projectId: "project-fixture" };
  pushToken.mockResolvedValueOnce({ data: "ExpoPushToken[" + "a".repeat(22) + "]" });
  disk.set(bindingSlot, JSON.stringify(owner));
  let latest = 0;
  let fail = false;
  lan.startRequest.mockImplementation((id, url, pin, method, headers, body) => {
    const payload = url.endsWith("/push")
      ? { status: body && JSON.parse(body).token === null ? "unregistered" : "registered" }
      : { instance, latest, events: latest ? [{ sequence: latest, status: "completed" }] : [] };
    queueMicrotask(() => {
      lan.emit(
        fail
          ? { id, type: "error" }
          : {
              id,
              type: "response",
              status: 200,
              headers: [["content-type", "application/json"]],
              body: JSON.stringify(payload),
            },
      );
    });
    return true;
  });
  await expect(enableNotifications(owner)).resolves.toBe("registered");
  expect(lan.startRequest.mock.calls).toHaveLength(3);

  // A pin change is an owner change even with an identical address and token.
  const replacement = { ...owner, lanPin: "00".repeat(32) };
  disk.set(bindingSlot, JSON.stringify(replacement));
  expect(await syncNotifications()).toBe(false);
  expect(await notificationsEnabled(replacement)).toBe(false);
  expect(lan.startRequest.mock.calls).toHaveLength(3);

  disk.set(bindingSlot, JSON.stringify(owner));
  latest = 1;
  fail = true;
  await expect(syncNotifications()).rejects.toThrow("LAN transport failed");
  expect(schedule).not.toHaveBeenCalled();
  fail = false;
  await syncNotificationWake({ data: { dataString: '{"kind":"codexbun-notification-sync"}' } });
  expect(schedule).toHaveBeenCalledOnce();
  await disableNotifications(owner);

  expect(
    lan.startRequest.mock.calls.map(([, url, pin, method, headers, body]) => [
      url.replace(owner.origin, ""),
      pin,
      method,
      headers.authorization,
      headers["x-codexbun-protocol"],
      body && JSON.parse(body).token,
    ]),
  ).toEqual([
    ["/v1/notifications", owner.lanPin, "GET", `Bearer ${owner.token}`, "1-2", null],
    ["/v1/notifications/push", owner.lanPin, "GET", `Bearer ${owner.token}`, "1-2", null],
    [
      "/v1/notifications/push",
      owner.lanPin,
      "POST",
      `Bearer ${owner.token}`,
      "1-2",
      "ExpoPushToken[" + "a".repeat(22) + "]",
    ],
    ["/v1/notifications", owner.lanPin, "GET", `Bearer ${owner.token}`, "1-2", null],
    ["/v1/notifications", owner.lanPin, "GET", `Bearer ${owner.token}`, "1-2", null],
    ["/v1/notifications/push", owner.lanPin, "POST", `Bearer ${owner.token}`, "1-2", null],
  ]);
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps Android polling but skips push registration when androidPushEnabled is explicitly false", async () => {
  const owner = { token: "a".repeat(43), origin: "https://host.example" };
  const instance = crypto.randomUUID();
  disk.set(bindingSlot, JSON.stringify(owner));
  expo.easConfig = { projectId: "fixture-project" };
  expo.expoConfig.extra.androidPushEnabled = false;
  const fetch = vi.fn(async () => Response.json({ instance, latest: 0, events: [] }));
  vi.stubGlobal("fetch", fetch);
  await expect(enableNotifications(owner)).resolves.toBe("unconfigured");
  expect(register).toHaveBeenCalledOnce();
  expect(pushRegister).not.toHaveBeenCalled();
  expect(pushToken).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});
