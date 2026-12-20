import type { ConfigContext } from "expo/config";

function readProjectId(value: unknown, source: string) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value))
    throw Error(`${source} must be a public Expo project UUID.`);
  return value.toLowerCase();
}

export default function config({ config }: ConfigContext) {
  const shared = readProjectId(
    process.env.CODEXBUN_EXPO_PROJECT_ID || config.extra?.eas?.projectId,
    "CODEXBUN_EXPO_PROJECT_ID or extra.eas.projectId",
  );
  const android =
    readProjectId(
      process.env.CODEXBUN_ANDROID_EXPO_PROJECT_ID,
      "CODEXBUN_ANDROID_EXPO_PROJECT_ID",
    ) ?? shared;
  const ios =
    readProjectId(process.env.CODEXBUN_IOS_EXPO_PROJECT_ID, "CODEXBUN_IOS_EXPO_PROJECT_ID") ??
    shared;
  const platform = process.env.EAS_BUILD_PLATFORM;
  if (platform !== "android" && platform !== "ios" && android && ios && android !== ios)
    throw Error(
      "Expo config has one EAS project ID. Use a shared ID or separate platform environments.",
    );

  const projectId = platform === "ios" ? ios : platform === "android" ? android : (ios ?? android);
  // The manifest has one project ID; each runtime must also check its own opt-in.
  const androidPushEnabled = platform !== "ios" && !!android;
  const iosPushEnabled = platform !== "android" && !!ios;
  return {
    ...config,
    extra: {
      ...config.extra,
      ...(projectId && { eas: { ...config.extra?.eas, projectId } }),
      androidPushEnabled,
      iosPushEnabled,
    },
    plugins: [
      ...(config.plugins ?? []),
      // iOS receives visible APNs alerts without requesting background remote notification wakes.
      ["expo-notifications", { enableRemoteNotifications: iosPushEnabled }],
    ],
  } satisfies ConfigContext["config"];
}
