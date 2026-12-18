import type { CcsFootprint } from "@shared/composer/composerModel";
import type { DesktopNotificationPreferences } from "@shared/app/notifications";
import type { ProviderSettings } from "@shared/settings/providerSettings";
import { observeProvider } from "./composer/providerEvents";
import { displayReads } from "./displayReads";
import { getDesktopRpc } from "./platform/electrobun";

const providers = displayReads<ProviderSettings>(60_000);
const footprint = displayReads<CcsFootprint>(
  60_000,
  (value) => value === "found" || value === "not-found",
);
const notifications = displayReads<DesktopNotificationPreferences>(15_000);
export const invalidateProviders = providers.clear;
observeProvider(invalidateProviders);

export const readProviders = () =>
  providers.read("profiles", async () => (await getDesktopRpc()).request.getProviderSettings());
export const readCcsFootprint = () =>
  footprint.read("ccs", async () => (await getDesktopRpc()).request.getCcsFootprint());
export const readNotificationPreferences = () =>
  notifications.read("preferences", async () =>
    (await getDesktopRpc()).request.getDesktopNotificationPreferences(),
  );

export async function saveNotificationPreference(
  key: keyof DesktopNotificationPreferences,
  checked: boolean,
) {
  const { request } = await getDesktopRpc();
  // A different window may have edited another switch since the display snapshot was read.
  const saved = await request.setDesktopNotificationPreferences({ key, checked });
  notifications.clear();
  return saved;
}

export function preloadSettings() {
  return Promise.allSettled([readProviders(), readCcsFootprint(), readNotificationPreferences()]);
}
