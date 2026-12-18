import type { ConfigContext } from "expo/config";

export default function config({ config }: ConfigContext) {
  const projectId = process.env.CODEXBUN_ANDROID_EXPO_PROJECT_ID;
  if (projectId && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(projectId))
    throw Error("Expected a public Expo project UUID.");
  return {
    ...config,
    ...(projectId && {
      extra: { ...config.extra, eas: { ...config.extra?.eas, projectId } },
    }),
  };
}
