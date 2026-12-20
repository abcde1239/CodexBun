import { Platform } from "react-native";
import type { MobileUpdateState } from "./updateInfo";

export { mobileVersion, showReleases } from "./updateInfo";
export const mobilePlatform = Platform.OS === "ios" ? "iOS" : undefined;

// Metro selects appUpdates.android.ts only on Android. Other platforms have no APK updater.
const unsupported: MobileUpdateState = { phase: "unsupported", auto: false };
export const useMobileUpdate = () => unsupported;
export const changeAuto: (auto: boolean) => Promise<void> = async () => {};
export const updateMobile: (background?: boolean) => Promise<void> = async () => {};
export function startUpdateChecks() {}
