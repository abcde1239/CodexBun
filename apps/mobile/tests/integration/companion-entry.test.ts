import { expect, it, vi } from "vite-plus/test";

const { App, startup } = vi.hoisted(() => ({
  App: () => null,
  startup: vi.fn<(step: "response-task" | "root" | "updates", component?: unknown) => void>(),
}));

vi.mock("../../src/platform/notifications/responseTask", () => {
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

  expect(startup.mock.calls).toEqual([["response-task"], ["root", App], ["updates"]]);
});
