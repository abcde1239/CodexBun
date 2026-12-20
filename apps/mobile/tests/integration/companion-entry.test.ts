import { expect, it, vi } from "vite-plus/test";

const { App, startup } = vi.hoisted(() => ({
  App: () => null,
  startup: vi.fn<(step: "response-task" | "root" | "updates", component?: unknown) => void>(),
}));

vi.mock("expo-secure-store", () => ({
  getItem: (key: string) => (key === "codexbun.ui.locale" ? "ja-JP" : null),
}));
vi.mock("../../src/platform/notifications/responseTask", async () => {
  const { notificationTitle } = await import("@codexbun/presentation/locale");
  expect(notificationTitle("completed")).toBe("回答が完了しました");
  startup("response-task");
  return {};
});
vi.mock("expo", () => ({
  registerRootComponent: (component: unknown) => startup("root", component),
}));
vi.mock("../../src/app/App", () => ({ default: App }));
vi.mock("../../src/platform/updates/appUpdates", () => ({
  startUpdateChecks: () => startup("updates"),
}));

it("loads the response task before registering the app and starts updates once afterward", async () => {
  await import("../../src/index");

  const { navigationMessages } = await import("../../src/shared/ui/navigation");
  expect(navigationMessages.settings).toBe("設定");
  expect(startup.mock.calls).toEqual([["response-task"], ["root", App], ["updates"]]);
});
