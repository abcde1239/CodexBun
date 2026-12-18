import { expect, it, vi } from "vite-plus/test";
import {
  preloadSettings,
  readProviders,
  readNotificationPreferences,
  readCcsFootprint,
  saveNotificationPreference,
} from "@renderer/services/settingsReads";
import { publishProvider } from "@renderer/services/composer/providerEvents";
import { defaultDesktopNotifications } from "@shared/app/notifications";
import type { ProviderSettings } from "@shared/settings/providerSettings";
const request = vi.hoisted(() => ({
  getProviderSettings: vi.fn(),
  getCcsFootprint: vi.fn(),
  getDesktopNotificationPreferences: vi.fn(),
  setDesktopNotificationPreferences: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request }),
}));

it("joins a cold settings read, retries a failed hint and invalidates edited settings", async () => {
  const deferred = Promise.withResolvers<ProviderSettings>();
  const profiles = { activeId: null, profiles: [] };
  request.getProviderSettings.mockReturnValueOnce(deferred.promise).mockResolvedValue(profiles);
  request.getDesktopNotificationPreferences.mockResolvedValue(defaultDesktopNotifications);
  request.getCcsFootprint.mockRejectedValueOnce(Error("busy")).mockResolvedValue("not-found");
  const prefetch = preloadSettings();
  const firstOpen = readProviders();
  deferred.resolve(profiles);
  await prefetch;
  expect(await firstOpen).toEqual(profiles);
  expect(await readProviders()).toEqual(profiles);
  expect(request.getProviderSettings).toHaveBeenCalledTimes(1);
  expect(await readCcsFootprint()).toBe("not-found");
  expect(request.getCcsFootprint).toHaveBeenCalledTimes(2);
  publishProvider({ settings: profiles, switched: false });
  await readProviders();
  expect(request.getProviderSettings).toHaveBeenCalledTimes(2);
  await readNotificationPreferences();
  expect(request.getDesktopNotificationPreferences).toHaveBeenCalledTimes(1);
  const changedElsewhere = { ...defaultDesktopNotifications, completed: false };
  request.getDesktopNotificationPreferences.mockResolvedValue(changedElsewhere);
  const updated = { ...changedElsewhere, sound: false };
  request.setDesktopNotificationPreferences.mockResolvedValue(updated);
  expect(await saveNotificationPreference("sound", false)).toEqual(updated);
  expect(request.setDesktopNotificationPreferences).toHaveBeenCalledWith({
    key: "sound",
    checked: false,
  });
  request.getDesktopNotificationPreferences.mockResolvedValue(updated);
  expect(await readNotificationPreferences()).toEqual(updated);
});
